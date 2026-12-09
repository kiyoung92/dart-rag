// M6 E2E 시드: 상태 화면(중단·수집 오류·문서/요약 처리 현황·ZIP 보관)과 큰 원문 뷰어 데이터를 테스트 DB 에 직접 넣는다.
// 서버는 시스템 시계를 쓰므로 시각은 현재 기준 상대값으로 만든다. 실제 OpenDART·LLM 호출 없음.
import { sql } from 'drizzle-orm';
import type { Db } from '../../../src/db/client';
import { companyPollState } from '../../../src/db/schema/filings';
import { systemState } from '../../../src/db/schema/ops';
import { resetAlertData } from './alerts-data';
import { CAND, LNF, addFiling, addMember, rno } from './feed-data';
import { resetSummaryData } from './summary-data';

/** 알림·요약·원문 데이터와 M6 상태 데이터(작업, 감사 기록, 상한 버킷, 중단·보고 상태)를 모두 비운다 */
export async function resetStatusData(db: Db): Promise<void> {
  await resetSummaryData(db);
  await resetAlertData(db);
  await db.execute(
    sql`TRUNCATE TABLE jobs, poll_run, admin_audit_log, rate_limit_bucket, api_call_ledger RESTART IDENTITY CASCADE`,
  );
  await db.execute(sql`DELETE FROM system_state WHERE key IN ('dart_halt', 'slack_notify')`);
}

/** 활성 관심 회사 없이 깨끗한 상태 (resetStatusData 후 회사까지 비운다: 설정 안내 배너 검증용) */
export async function emptyWorkspace(db: Db): Promise<void> {
  await db.execute(
    sql`TRUNCATE TABLE company_poll_state, workspace_member RESTART IDENTITY CASCADE`,
  );
}

export interface HaltSeed {
  reason: 'config_error' | 'rate_limited' | 'maintenance';
  dartStatus?: string | null;
  dartMessage?: string | null;
  /** 현재로부터의 분 (rate_limited·maintenance 는 보통 미래) */
  untilMin?: number | null;
}

export async function setHalt(db: Db, h: HaltSeed): Promise<void> {
  const now = new Date();
  const value = {
    reason: h.reason,
    until: h.untilMin == null ? null : new Date(now.getTime() + h.untilMin * 60_000).toISOString(),
    dartStatus: h.dartStatus ?? null,
    dartMessage: h.dartMessage ?? null,
    keyFingerprint: 'e2eFingerprint',
    setAt: now.toISOString(),
  };
  await db
    .insert(systemState)
    .values({ key: 'dart_halt', value, updatedAt: now })
    .onConflictDoUpdate({ target: systemState.key, set: { value, updatedAt: now } });
}

export async function clearHaltRow(db: Db): Promise<void> {
  await db.execute(sql`DELETE FROM system_state WHERE key = 'dart_halt'`);
}

export async function haltRowExists(db: Db): Promise<boolean> {
  const res = await db.execute(sql`SELECT 1 FROM system_state WHERE key = 'dart_halt'`);
  return res.rows.length > 0;
}

export async function setPollState(
  db: Db,
  corpCode: string,
  o: {
    successMinAgo?: number | null;
    errorClass?: string | null;
    dartStatus?: string | null;
    failures?: number;
  },
): Promise<void> {
  const now = Date.now();
  const value = {
    corpCode,
    lastSuccessAt: o.successMinAgo == null ? null : new Date(now - o.successMinAgo * 60_000),
    lastAttemptAt: new Date(now - 60_000),
    lastErrorClass: o.errorClass ?? null,
    lastDartStatus: o.dartStatus ?? null,
    consecutiveFailures: o.failures ?? 0,
  };
  await db
    .insert(companyPollState)
    .values(value)
    .onConflictDoUpdate({ target: companyPollState.corpCode, set: value });
}

/** 후보 회사 n 곳을 관심 회사에 추가한다 (백필 완료). 기본 구성원(엘앤에프 등)과 겹치지 않는다 */
export async function seedMembers(db: Db, n: number): Promise<string[]> {
  const codes = Array.from({ length: n }, (_, i) => CAND(i + 1).code);
  for (const c of codes) await addMember(db, c);
  return codes;
}

export const DOC_STATUSES = [
  'pending',
  'fetched',
  'not_found',
  'extract_failed',
  'deferred_cap',
] as const;
export const SUMMARY_STATUS_LIST = [
  'queued',
  'waiting_source',
  'generating',
  'ready',
  'no_source',
  'validation_failed',
  'cap_exceeded',
  'failed',
  'disabled',
] as const;

/** 문서 상태별 N 건, 요약 상태별 M 건(모두 서로 다른 공시)과 ZIP 보관 행 */
export async function seedPipelineCounts(
  db: Db,
  docs: Partial<Record<(typeof DOC_STATUSES)[number], number>>,
  summaries: Partial<Record<(typeof SUMMARY_STATUS_LIST)[number], number>>,
  zip: { count: number; bytesEach: number },
): Promise<void> {
  let seq = 100;
  const nextNo = () => rno('2026-02-12', seq++);
  const base = {
    corpCode: LNF.code,
    corpName: LNF.name,
    reportNm: '주요사항보고서(유상증자결정)',
    rceptDt: '2026-02-12',
  };
  let zipLeft = zip.count;
  for (const [status, n] of Object.entries(docs)) {
    for (let i = 0; i < (n ?? 0); i++) {
      const rceptNo = nextNo();
      await addFiling(db, { ...base, rceptNo });
      const withZip = zipLeft > 0;
      if (withZip) zipLeft -= 1;
      await db.execute(sql`
        INSERT INTO filing_document (rcept_no, status, created_at, updated_at, zip_bytes, zip_size)
        VALUES (${rceptNo}, ${status}, now(), now(),
                ${withZip ? sql`decode(repeat('ab', 8), 'hex')` : sql`NULL`},
                ${withZip ? zip.bytesEach : null})
      `);
    }
  }
  for (const [status, n] of Object.entries(summaries)) {
    for (let i = 0; i < (n ?? 0); i++) {
      const rceptNo = nextNo();
      await addFiling(db, { ...base, rceptNo });
      await db.execute(sql`
        INSERT INTO filing_summary (rcept_no, status, created_at) VALUES (${rceptNo}, ${status}, now())
      `);
    }
  }
}

/** 문단 n 개짜리 큰 원문 파일 1개 (fetched). 각 문단은 정확히 len 글자 (한글, 3바이트/글자) */
export async function seedBigSourceFile(
  db: Db,
  rceptNo: string,
  fileName: string,
  n: number,
  len: number,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO filing_document (rcept_no, status, created_at, updated_at, fetched_at, extractor_version)
    VALUES (${rceptNo}, 'fetched', now(), now(), now(), 1)
  `);
  await db.execute(sql`
    INSERT INTO document_file (rcept_no, file_name, seq, encoding, text_sha256, char_count)
    VALUES (${rceptNo}, ${fileName}, 0, 'utf-8', ${'a'.repeat(64)}, ${n * (len + 1)})
  `);
  await db.execute(sql`
    INSERT INTO document_paragraph (rcept_no, file_name, para_id, seq, kind, text, char_start, char_end)
    SELECT ${rceptNo}, ${fileName}, 'p' || lpad(g::text, 5, '0'), g, 'para',
           lpad(g::text, ${len}::int, '가'),
           g * (${len}::int + 1), g * (${len}::int + 1) + ${len}::int
    FROM generate_series(0, ${n - 1}) g
  `);
}

export async function jobCount(db: Db, queue = 'poll.run'): Promise<number> {
  const res = await db.execute(sql`SELECT count(*)::int AS n FROM jobs WHERE queue = ${queue}`);
  return Number((res.rows[0] as { n: number }).n);
}

export async function auditActions(db: Db): Promise<string[]> {
  const res = await db.execute(sql`SELECT action FROM admin_audit_log ORDER BY id`);
  return (res.rows as Array<{ action: string }>).map((r) => r.action);
}

export async function mutationState(
  db: Db,
): Promise<{ jobs: number; audits: number; halt: boolean }> {
  const j = await db.execute(sql`SELECT count(*)::int AS n FROM jobs`);
  const a = await db.execute(sql`SELECT count(*)::int AS n FROM admin_audit_log`);
  return {
    jobs: Number((j.rows[0] as { n: number }).n),
    audits: Number((a.rows[0] as { n: number }).n),
    halt: await haltRowExists(db),
  };
}
