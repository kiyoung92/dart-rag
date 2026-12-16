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
  // P3-M1: 재무 적재 상태와 값 (다른 스펙이 남긴 행이 /status 재무 섹션을 흔들지 않게 한다)
  await db.execute(sql`TRUNCATE TABLE fin_load_period, fin_key_account`);
  // P3-M3: 전체 재무제표 스냅숏·응답 원본도 비운다 (다른 스펙이 남긴 행이 /compare/statements 를 흔들지 않게 한다)
  await db.execute(sql`TRUNCATE TABLE fin_full_statement, fin_raw_statement`);
  // P4-M1: 지분 데이터 테이블 7개와 실행 기록 (다른 스펙이 남긴 행이 /status 지분 섹션을 흔들지 않게 한다)
  await db.execute(
    sql`TRUNCATE TABLE own_source_state, own_major_holding, own_filing_meta, own_period_report, own_holder, own_holder_change, own_share_total`,
  );
  await db.execute(
    sql`DELETE FROM system_state WHERE key IN ('dart_halt', 'slack_notify', 'ownership_run')`,
  );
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

export const REPORT_STATUS_LIST = [
  'waiting_source',
  'queued',
  'indexing',
  'ready',
  'failed',
] as const;
/** 실패한 보고서 행에 넣는 오류 코드 (방문자 화면·페이로드에 나오면 안 된다) */
export const REPORT_ERROR_SENTINEL = 'e2e_report_error_sentinel';

export interface SeededReports {
  /** 현재 버전·이전 버전 보고서의 접수번호 (방문자 화면·페이로드에 나오면 안 된다) */
  rceptNos: string[];
}

/**
 * 사업보고서 색인 행(P2-M1)을 상태별 N 건 시드한다. 현재 버전(is_current)은 상태별 건수만큼,
 * 이전(대체된) 버전은 superseded 건. 공시는 탐색으로만 들어온 숨은 행(origin=report_discovery)이다.
 * 현재 버전은 (회사, 사업연도)당 1개이므로 현재 버전마다 서로 다른 사업연도를 쓴다.
 */
export async function seedReportCounts(
  db: Db,
  counts: Partial<Record<(typeof REPORT_STATUS_LIST)[number], number>>,
  superseded = 0,
  /** ready 보고서 1건당 chunk_count (P2-M2) */
  readyChunkCount = 1,
): Promise<SeededReports> {
  let seq = 700;
  let year = 1950;
  const rceptNos: string[] = [];
  const add = async (status: string, isCurrent: boolean) => {
    const rceptNo = rno('2025-03-10', seq++);
    rceptNos.push(rceptNo);
    await addFiling(db, {
      rceptNo,
      corpCode: LNF.code,
      corpName: LNF.name,
      reportNm: '사업보고서 (2024.12)',
      rceptDt: '2025-03-10',
      isBackfill: true,
    });
    await db.execute(
      sql`UPDATE filing SET origin = 'report_discovery' WHERE rcept_no = ${rceptNo}`,
    );
    await db.execute(sql`
      INSERT INTO filing_document (rcept_no, status, created_at, updated_at)
      VALUES (${rceptNo}, ${status === 'queued' || status === 'ready' ? 'fetched' : 'pending'}, now(), now())
    `);
    // ready 는 색인 메타데이터가 있어야 한다 (0008 의 report_ready_chk)
    const ready = status === 'ready';
    await db.execute(sql`
      INSERT INTO report (rcept_no, corp_code, fiscal_period, is_current, index_status, error_code,
                          discovered_at, updated_at, superseded_at,
                          chunk_count, chunker_version, embed_model, indexed_at)
      VALUES (${rceptNo}, ${LNF.code}, ${isCurrent ? `${year++}.12` : '1900.12'}, ${isCurrent}, ${status},
              ${status === 'failed' ? REPORT_ERROR_SENTINEL : null}, now(), now(),
              ${isCurrent ? null : sql`now()`},
              ${ready ? readyChunkCount : null}, ${ready ? 1 : null},
              ${ready ? 'bge-m3' : null}, ${ready ? sql`now()` : sql`NULL`})
    `);
  };
  for (const [status, n] of Object.entries(counts)) {
    for (let i = 0; i < (n ?? 0); i++) await add(status, true);
  }
  for (let i = 0; i < superseded; i++) await add('waiting_source', false);
  return { rceptNos };
}

/** 색인 실패 보고서 시드 항목 */
export interface ReportFailureSeed {
  /** 고정 오류 코드 (예: 'embedding_unavailable') 또는 원문 수집 실패 코드 */
  errorCode: string;
  /** 원문 상태 (기본 fetched: 재색인 가능) */
  docStatus?: 'fetched' | 'not_found' | 'pending' | 'extract_failed';
  /** 실패 시각 (현재로부터 몇 분 전, 기본 0) */
  failedMinAgo?: number;
}

export interface SeededReportFailure {
  reportId: number;
  rceptNo: string;
}

/**
 * 색인 실패한 현재 사업보고서 시드 (P2-M2). 회사는 LNF 이고 사업연도는 매번 다르다.
 * 실패 목록(관리자 전용)과 재색인 버튼 검증용이다. 방문자 화면·페이로드에는 접수번호·오류 코드가 나오면 안 된다.
 */
export async function seedReportFailures(
  db: Db,
  items: ReportFailureSeed[],
): Promise<SeededReportFailure[]> {
  const out: SeededReportFailure[] = [];
  let seq = 800;
  let year = 1960;
  for (const item of items) {
    const rceptNo = rno('2025-03-11', seq++);
    await addFiling(db, {
      rceptNo,
      corpCode: LNF.code,
      corpName: LNF.name,
      reportNm: '사업보고서 (2024.12)',
      rceptDt: '2025-03-11',
      isBackfill: true,
    });
    await db.execute(
      sql`UPDATE filing SET origin = 'report_discovery' WHERE rcept_no = ${rceptNo}`,
    );
    const docStatus = item.docStatus ?? 'fetched';
    await db.execute(sql`
      INSERT INTO filing_document (rcept_no, status, created_at, updated_at, fetched_at)
      VALUES (${rceptNo}, ${docStatus}, now(), now(), ${docStatus === 'fetched' ? sql`now()` : sql`NULL`})
    `);
    const res = await db.execute(sql`
      INSERT INTO report (rcept_no, corp_code, fiscal_period, is_current, index_status, error_code,
                          discovered_at, updated_at)
      VALUES (${rceptNo}, ${LNF.code}, ${`${year++}.12`}, true, 'failed', ${item.errorCode}, now(),
              now() - make_interval(mins => ${item.failedMinAgo ?? 0}))
      RETURNING id
    `);
    out.push({ reportId: Number((res.rows[0] as { id: number | string }).id), rceptNo });
  }
  return out;
}

/** 색인 중(indexing) 보고서 1건과 청크 total 개 (그중 embedded 개는 임베딩 완료) */
export async function seedIndexingProgress(
  db: Db,
  total: number,
  embedded: number,
): Promise<number> {
  await seedReportCounts(db, { indexing: 1 });
  const res = await db.execute(sql`SELECT id FROM report WHERE index_status = 'indexing' LIMIT 1`);
  const reportId = Number((res.rows[0] as { id: number | string }).id);
  // indexing 동안 embed_model 은 목표 모델이다: 진행은 이 모델로 임베딩된 청크만 센다
  await db.execute(sql`UPDATE report SET embed_model = 'bge-m3' WHERE id = ${reportId}`);
  await db.execute(sql`
    INSERT INTO report_chunk (report_id, chunk_no, file_name, start_seq, end_seq, heading_path, body)
    SELECT ${reportId}, g, 'a.xml', g, g, ARRAY[]::text[], '본문 ' || g FROM generate_series(0, ${total - 1}) g
  `);
  if (embedded > 0) {
    await db.execute(sql`
      UPDATE report_chunk SET embedding = array_fill(0.1::float4, ARRAY[1024])::vector,
             embedding_model = 'bge-m3', embedded_at = now()
      WHERE report_id = ${reportId} AND chunk_no < ${embedded}
    `);
  }
  return reportId;
}

export async function reportState(
  db: Db,
  reportId: number,
): Promise<{ indexStatus: string; errorCode: string | null }> {
  const res = await db.execute(
    sql`SELECT index_status, error_code FROM report WHERE id = ${reportId}`,
  );
  const r = res.rows[0] as { index_status: string; error_code: string | null };
  return { indexStatus: r.index_status, errorCode: r.error_code };
}

/** 재무 적재 실패 배치(관리자 전용)의 식별 가능한 값 — 방문자 화면·페이로드(HTML·RSC)에 나오면 안 된다 (P3-18) */
export const FIN_ADMIN_ONLY = {
  /** 실패 배치 corp_code 범위 */
  firstA: '00555001',
  lastA: '00555100',
  firstB: '00666001',
  lastB: '00666050',
  /** 실패 오류 분류 코드 */
  errorClassA: 'dart_021',
  errorClassB: 'invalid_response',
} as const;

/** 방문자에게 나오면 안 되는 재무 관리자 전용 문자열 */
export const FIN_ADMIN_ONLY_STRINGS: string[] = [
  FIN_ADMIN_ONLY.firstA,
  FIN_ADMIN_ONLY.lastA,
  FIN_ADMIN_ONLY.firstB,
  FIN_ADMIN_ONLY.lastB,
  FIN_ADMIN_ONLY.errorClassA,
  FIN_ADMIN_ONLY.errorClassB,
  '실패 배치 (관리자 전용)',
  'fin-failure',
  '재무 데이터 지금 갱신',
  '/api/admin/financials/refresh',
];

/**
 * 재무 적재 기간 3개를 시드한다 (P3-M1, /status 재무 섹션 검증용):
 * - 2025: 완료 (3,912개 회사), 실패 배치 2건(관리자 전용 목록) — 하나는 긴 범위 문자열 점검용
 * - 2024: 완료 (3,875개 회사), 실패 없음
 * - 2023: 일시 중단(soft_cap), 1,500개 회사 — 마지막 완료 없음
 */
export async function seedFinPeriods(db: Db): Promise<void> {
  const now = Date.now();
  const iso = (msAgo: number) => new Date(now - msAgo).toISOString();
  const failures = [
    {
      first: FIN_ADMIN_ONLY.firstB,
      last: FIN_ADMIN_ONLY.lastB,
      size: 50,
      errorClass: FIN_ADMIN_ONLY.errorClassB,
      dartStatus: null,
      at: iso(2 * 3_600_000),
    },
    {
      first: FIN_ADMIN_ONLY.firstA,
      last: FIN_ADMIN_ONLY.lastA,
      size: 100,
      errorClass: FIN_ADMIN_ONLY.errorClassA,
      dartStatus: '021',
      at: iso(1 * 3_600_000),
    },
  ];
  await db.execute(sql`
    INSERT INTO fin_load_period (bsns_year, reprt_code, status, stop_reason, pass_started_at, last_attempt_at,
                                 last_completed_at, cursor_corp_code, corp_count, batches_ok, batches_no_data,
                                 batches_failed, failures, updated_at)
    VALUES
      (2025, '11011', 'completed', NULL, ${iso(86_400_000)}, ${iso(86_000_000)}, ${iso(86_000_000)}, NULL,
       3912, 39, 0, 2, ${JSON.stringify(failures)}::jsonb, now()),
      (2024, '11011', 'completed', NULL, ${iso(5 * 86_400_000)}, ${iso(5 * 86_400_000)},
       ${iso(5 * 86_400_000)}, NULL, 3875, 41, 0, 0, '[]'::jsonb, now()),
      (2023, '11011', 'paused', 'soft_cap', ${iso(3_600_000)}, ${iso(1_800_000)}, NULL, '00300000',
       1500, 15, 0, 0, '[]'::jsonb, now())
  `);
}

/** fin.bulk_load 작업 수 (상태 무관) */
export async function finJobCount(db: Db): Promise<number> {
  return jobCount(db, 'fin.bulk_load');
}

/** 지분 항목 실패(관리자 전용)의 식별 가능한 값 — 방문자 화면·페이로드(HTML·RSC)에 나오면 안 된다 (P4-19) */
export const OWN_ADMIN_ONLY = {
  /** 실패 오류 분류 코드 (형식 ^[a-z0-9_]{1,40}$ 를 만족하는 유일한 값) */
  errorClassA: 'own_e2e_sentinel_a',
  errorClassB: 'own_e2e_sentinel_b',
  /** OpenDART 상태 코드 */
  dartStatusB: '021',
} as const;

/** 방문자에게 나오면 안 되는 지분 관리자 전용 문자열 */
export const OWN_ADMIN_ONLY_STRINGS: string[] = [
  OWN_ADMIN_ONLY.errorClassA,
  OWN_ADMIN_ONLY.errorClassB,
  '실패 항목 (관리자 전용)',
  'ownership-failures',
  'ownership-failure"',
  '지분 데이터 실패 항목 표',
];

/**
 * 지분 적재 상태를 시드한다 (P4-M1, /status 지분 섹션 검증용). 회사 corpCode 는 마스터에 있는 회사여야 한다.
 * - 대량보유(majorstock): 데이터 1건 + 성공 (own_source_state ok)
 * - 최대주주(hyslr) 2025: ok, 2024: 실패(오류 A, 연속 2회, 더 오래된 시도)
 * - 주식 총수(stock_tot) 2025: 실패(오류 B + 상태 021, 연속 1회, 더 최근 시도)
 * - 마지막 실행: 보류(soft_cap), 보류 시작 시각 포함
 */
export async function seedOwnership(db: Db, corpCode: string): Promise<void> {
  const now = Date.now();
  const iso = (msAgo: number) => new Date(now - msAgo).toISOString();
  const R = '20260301000123';
  await db.execute(sql`
    INSERT INTO own_source_state (corp_code, source, status, row_count, fetched_at, attempted_at, updated_at)
    VALUES (${corpCode}, 'majorstock', 'ok', 1, ${iso(3_600_000)}, ${iso(3_600_000)}, now())`);
  await db.execute(sql`
    INSERT INTO own_major_holding (corp_code, rcept_no, rcept_dt, repror, repror_key, stkqy, stkrt, raw, first_seen_at, updated_at)
    VALUES (${corpCode}, ${R}, '2026-03-01', '홍길동', '홍길동', 1000, 5.12, '{}'::jsonb, now(), now())`);
  await db.execute(sql`
    INSERT INTO own_period_report (corp_code, source, bsns_year, reprt_code, status, rcept_no, row_count, content_sha256, fetched_at, attempted_at, updated_at)
    VALUES (${corpCode}, 'hyslr', 2025, '11011', 'ok', ${R}, 1, repeat('a', 64), ${iso(3_600_000)}, ${iso(3_600_000)}, now())`);
  await db.execute(sql`
    INSERT INTO own_period_report (corp_code, source, bsns_year, reprt_code, status, attempted_at, consecutive_failures, last_error_class, updated_at)
    VALUES (${corpCode}, 'hyslr', 2024, '11011', 'failed', ${iso(2 * 3_600_000)}, 2, ${OWN_ADMIN_ONLY.errorClassA}, now())`);
  await db.execute(sql`
    INSERT INTO own_period_report (corp_code, source, bsns_year, reprt_code, status, attempted_at, consecutive_failures, last_error_class, last_dart_status, updated_at)
    VALUES (${corpCode}, 'stock_tot', 2025, '11011', 'failed', ${iso(1_800_000)}, 1, ${OWN_ADMIN_ONLY.errorClassB}, ${OWN_ADMIN_ONLY.dartStatusB}, now())`);
  await db.execute(sql`
    INSERT INTO system_state (key, value, updated_at)
    VALUES ('ownership_run', ${JSON.stringify({
      corpCode,
      outcome: 'deferred',
      stopReason: 'soft_cap',
      at: iso(900_000),
      deferredSince: iso(7_200_000),
    })}::jsonb, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`);
}

/** ownership.refresh 작업 수 (상태 무관) */
export async function ownershipJobCount(db: Db): Promise<number> {
  return jobCount(db, 'ownership.refresh');
}
