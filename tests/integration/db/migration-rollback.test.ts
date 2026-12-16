// H10 (ADR-034): docs/DATA_MODEL.md 의 수동 롤백 SQL(0013, 0012, 0011, 0010, 0009, 0008, 0007, 0006, 0005, 0004)을 마커로 추출해 그대로 실행하고 결과를 검증한다.
// - 일회용 DB(dart_api_mrb_test)에서 head(0000~0013)까지 마이그레이션 → 데이터 시드 → 0013 블록 → 0012 블록 → 0011 블록 → 0010 블록 → 0009 블록 → 0008 블록 → 0007 블록 → 0006 블록 → 0005 블록 → 0004 블록 실행
//   (행의 created_at 이 큰 순서대로 0013 → 0012 → 0011 → 0010 → 0009 → 0008 → 0007 → 0006 → 0005 → 0004 로 롤백한다. 뒤 마이그레이션이 남으면 migrator 가 앞 마이그레이션을 다시 적용하지 않는다)
// - P4-M1: 0013 블록은 ownership.refresh 작업·system_state 의 ownership_run 키와 지분 테이블 7개(own_*)를 지우고 이력에서 0013 행만 지운다.
//   api_call_ledger 의 ownership 용도 행, 다른 작업, 다른 system_state 키, 0012 의 전체 재무제표 행은 보존한다.
//   다시 마이그레이션하면 0013 이 재적용되어 빈 테이블이 생긴다
// - P3-M3: 0012 블록은 fin.fetch_full 작업과 fin_full_statement·fin_raw_statement 테이블을 지우고 이력에서 0012 행만 지운다.
//   api_call_ledger 의 fin_full 용도 행, 다른 작업, 0011 의 재무 테이블(fin_key_account·fin_load_period) 행은 보존한다.
//   다시 마이그레이션하면 0012 가 재적용되어 빈 테이블이 생긴다
// - P3-M1: 0011 블록은 fin.bulk_load 작업과 fin_key_account·fin_load_period 테이블을 지우고 이력에서 0011 행만 지운다.
//   api_call_ledger 의 fin_bulk 용도 행과 다른 작업은 보존한다. 다시 마이그레이션하면 0011 이 재적용되어 빈 테이블이 생긴다
// - P2-M5 이월: 0010 블록은 report_chunk 본문 trgm GIN 인덱스(gin_trgm_ops)를 복원하고 이력에서 0010 행만 지우며 청크 행·다른 인덱스는 건드리지 않는다.
//   다시 마이그레이션하면 0010 이 재적용되어 인덱스가 다시 없어진다
// - P2-M3: 0009 블록은 qa_answer 인용(owner_type 'qa_answer')·qa_answer·qa_question 삭제, qa.answer 작업 삭제(다른 작업 보존),
//   llm_call 의 qa_answer 원장·qa 감사 기록·summary_bullet 인용 보존, 이력 정리를 검증한다.
//   0009 가 남은 채 0007 블록을 먼저 실행하면 qa_question → report FK 때문에 실패하고 롤백된다 (순서 강제)
// - P2-M2: 0008 블록은 report_chunk 삭제, 색인 결과·색인 실패 코드 보고서를 queued 로 되돌림(원문 수집 실패 코드는 보존),
//   report 색인 열·제약 삭제, report.index 작업 삭제(summary.generate 등 다른 작업·감사 기록은 보존), 이력 정리를 검증한다.
//   0008 이 남은 채 0007 블록을 먼저 실행하면 FK·vector 열 때문에 실패하고 롤백된다 (순서 강제)
// - P2-M1: 0007 블록은 report·report_discovery_state 삭제, 보고서 원문·탐색으로만 들어온 숨은 공시 삭제(알림·요약 공시는 보존),
//   filing.origin 제거, report.discover 작업 삭제, 이력 정리, (superuser 일 때) vector 확장 삭제를 검증한다
// - 검증: 0006 인덱스 복원(alert_created_idx 복원, 새 인덱스 2개 삭제, 데이터 무손실), 새 테이블 삭제, role 복원,
//   제약·인덱스 복원, alert.role_at_detection 근사 복원, 마이그레이션 이력 정리,
//   다시 마이그레이션하면 0004·0005·0006 이 깨끗하게 재적용됨
// - 부정 사례: 활성 켜짐 2곳이면 0004 블록이 유니크 인덱스에서 실패하고 트랜잭션 롤백으로 스키마가 그대로임
// - 문서 의존: 마커(0004·0005·0006·0007·0008·0009·0010·0011·0012·0013)가 없거나 0005 블록에 자리표시자(`<0005 journal when>`)가 남아 있으면 명확히 실패한다 (조용히 통과하지 않음)
// - 공용 테스트 DB 는 건드리지 않는다. DATA_MODEL_PATH 환경 변수로 다른 문서 사본을 지정할 수 있다 (기본 docs/DATA_MODEL.md)
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool } from '@/db/client';
import { MIGRATIONS_FOLDER, runMigrations } from '@/db/migrate';
import { assertTestDatabase, getTestDatabaseUrl } from '../../support/db';

const THROWAWAY_DB = 'dart_api_mrb_test';
const PLACEHOLDER = '<0005 journal when>';
const DOC_PATH = process.env.DATA_MODEL_PATH ?? path.resolve(process.cwd(), 'docs/DATA_MODEL.md');

const baseUrl = new URL(getTestDatabaseUrl());
const adminUrl = new URL(baseUrl);
adminUrl.pathname = '/postgres';
const throwawayUrl = new URL(baseUrl);
throwawayUrl.pathname = `/${THROWAWAY_DB}`;

let admin: pg.Pool;
let pool: pg.Pool;
let doc: string;

const code = (n: number) => String(n).padStart(8, '0');
const T0 = '2026-01-01T00:00:00.000Z';
const T1 = '2026-02-01T00:00:00.000Z';
const T2 = '2026-02-15T00:00:00.000Z';
const T3 = '2026-03-01T00:00:00.000Z';

/** 마커 바로 뒤의 ```sql 펜스 안 내용을 돌려준다. 마커나 펜스가 없으면 명확히 실패한다 */
function extractBlock(markdown: string, marker: string): string {
  const at = markdown.indexOf(marker);
  if (at < 0) throw new Error(`DATA_MODEL.md 에 마커가 없습니다: ${marker}`);
  const rest = markdown.slice(at + marker.length);
  const open = /^\s*```sql\n/.exec(rest);
  if (!open) throw new Error(`마커 ${marker} 바로 뒤에 \`\`\`sql 펜스가 없습니다`);
  const body = rest.slice(open[0].length);
  const close = body.indexOf('\n```');
  if (close < 0) throw new Error(`마커 ${marker} 의 SQL 펜스가 닫히지 않았습니다`);
  return body.slice(0, close);
}

async function journalWhen(tag: string): Promise<number> {
  const journal = JSON.parse(
    await readFile(path.join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
  ) as { entries: Array<{ tag: string; when: number }> };
  const entry = journal.entries.find((e) => e.tag === tag);
  if (!entry) throw new Error(`저널에 ${tag} 가 없습니다`);
  return entry.when;
}

async function dropThrowawayDb() {
  await admin.query(`DROP DATABASE IF EXISTS ${THROWAWAY_DB} WITH (FORCE)`);
}

async function recreateDbAtHead() {
  await pool?.end();
  await dropThrowawayDb();
  await admin.query(`CREATE DATABASE ${THROWAWAY_DB}`);
  await runMigrations(throwawayUrl.toString(), MIGRATIONS_FOLDER);
  pool = createPool(throwawayUrl.toString(), { max: 3, applicationName: 'dart-api-mrb-test' });
}

const q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
  (await pool.query(text, params)).rows as T[];

/** 트랜잭션 블록(BEGIN ... COMMIT)을 한 연결에서 그대로 실행한다. 실패하면 ROLLBACK 하고 오류를 다시 던진다 */
async function runBlock(sqlText: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query(sqlText);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

beforeAll(async () => {
  assertTestDatabase(throwawayUrl.toString());
  admin = createPool(adminUrl.toString(), { max: 1, applicationName: 'dart-api-mrb-admin' });
  doc = await readFile(DOC_PATH, 'utf8');
});

afterAll(async () => {
  await pool?.end().catch(() => undefined);
  await dropThrowawayDb().catch(() => undefined);
  await admin?.end();
});

/** head 스키마(large_holding_alert 모델)에 데이터를 넣는다 */
async function seed() {
  await q(
    `INSERT INTO corp (corp_code, corp_name, stock_code)
     SELECT lpad(g::text, 8, '0'), '회사' || g, lpad((100000 + g)::text, 6, '0') FROM generate_series(1, 8) g`,
  );
  const m = (n: number, alertOn: boolean, from: string, to: string | null) =>
    q(
      `INSERT INTO workspace_member
         (corp_code, large_holding_alert, effective_from, effective_to, backfill_status, created_by, created_at)
       VALUES ($1, $2, $3, $4, 'done', 'admin', $3)`,
      [code(n), alertOn, from, to],
    );
  await m(4, true, T0, T1); // 종료된 켜짐 이력 → 'our'
  await m(2, false, T0, T1); // 종료된 꺼짐 이력(재추가 전 행) → 'peer'
  await m(1, true, T1, null); // 활성 켜짐 1곳 → 'our'
  await m(2, false, T2, null); // 활성 꺼짐 → 'peer'
  await m(3, false, T2, null);

  const filingCols = `(rcept_no, corp_code, corp_name, report_nm, base_report_nm, category, classifier_version, rcept_dt, first_seen_at, raw)`;
  const alerts: Array<[string, number, string]> = [
    ['20260301000001', 1, T3], // 활성 켜짐 중 → our
    ['20260301000002', 2, T3], // 활성 꺼짐 중 → peer
    ['20260101000003', 4, '2026-01-15T00:00:00.000Z'], // 종료된 켜짐 이력 기간 중 → our
    ['20260301000004', 4, T3], // 이력 종료 이후, 활성 멤버십 없음 → peer (기본값)
    ['20260301000005', 5, T3], // 멤버십 없음 → peer
  ];
  for (const [no, n] of alerts) {
    await q(
      `INSERT INTO filing ${filingCols} VALUES ($1, $2, $3, '주요사항보고서(회사합병결정)', '주요사항보고서(회사합병결정)', 'merger', 1, '2026-03-01', $4, '{}'::jsonb)`,
      [no, code(n), `회사${n}`, T3],
    );
  }
  for (const [no, n, at] of alerts) {
    await q(
      `INSERT INTO alert (rcept_no, corp_code, category, created_at) VALUES ($1, $2, 'merger', $3)`,
      [no, code(n), at],
    );
  }
  await q(
    `INSERT INTO admin_audit_log (occurred_at, actor, action, target, detail)
     VALUES ($1, 'admin', 'workspace.large_holding_alert_set', $2, '{"from":false,"to":true}'::jsonb)`,
    [T3, code(1)],
  );
  await q(
    `INSERT INTO rate_limit_bucket (bucket, window_start, window_end, count)
     VALUES ('admin.mutation', $1, $2, 3)`,
    [T3, '2026-03-01T00:01:00.000Z'],
  );
  // 0006 인덱스가 걸린 테이블에 데이터를 둔다 (롤백이 데이터를 건드리지 않는지 확인)
  await q(
    `INSERT INTO jobs (queue, status, dedupe_key, payload) VALUES
       ('backfill.company', 'succeeded', 'backfill:00000001', '{}'::jsonb),
       ('backfill.company', 'failed', 'backfill:00000001', '{}'::jsonb),
       ('poll.run', 'dead', 'poll', '{}'::jsonb),
       ('poll.run', 'queued', 'poll', '{}'::jsonb)`,
  );
}

/** 0007 데이터: 숨은 공시·보고서·원문, 알림 공시의 원문·요약, 작업, 원장 (롤백의 삭제·보존 범위 검증용) */
const H_REPORT = '20250310000001'; // 탐색으로만 들어온 숨은 보고서 (report + 원문 + 문단) → 모두 삭제
const H_SUPERSEDED = '20240312000002'; // 대체된 이전 버전 보고서 (report 행 is_current=false) → 모두 삭제
const H_WITH_ALERT = '20250311000003'; // 숨은 공시지만 알림이 있다 (비정상 데이터 방어) → 공시 보존
const H_WITH_DOC = '20250312000004'; // 숨은 공시, report 는 없지만 원문이 있다 → 공시 보존
const V_REPORT = '20260310000005'; // Phase 1 이 저장한 사업보고서(origin=list) + report + 원문 → 공시 보존, report·원문 삭제
const E_EVENT = '20260301000001'; // 알림 공시(기존 seed 의 첫 알림) + 원문 + 요약 → 원문·요약 보존

// P2-M2 시드 (0008 롤백 검증용). 기존 0007 시드 보고서의 상태를 바꾸고 보고서 2건을 더한다
const X_INDEXING = '20260311000006'; // 색인 중 + 임베딩 안 된 청크 (corp 2)
const X_FAILED_DOC = '20260312000007'; // 원문 수집 실패 코드(dart_013) 로 failed (corp 3) → 롤백 후에도 보존
const ZERO_VECTOR = `array_fill(0.1::float4, ARRAY[1024])::vector`;

async function seed0008() {
  const cols = `(rcept_no, corp_code, corp_name, report_nm, base_report_nm, category, classifier_version, rcept_dt, first_seen_at, raw, origin, is_backfill)`;
  for (const [no, n, dt] of [
    [X_INDEXING, 2, '2026-03-11'],
    [X_FAILED_DOC, 3, '2026-03-12'],
  ] as const) {
    await q(
      `INSERT INTO filing ${cols} VALUES ($1, $2, $3, '사업보고서 (2025.12)', '사업보고서', 'periodic_report', 1, $4, $5, '{}'::jsonb, 'list', true)`,
      [no, code(n), `회사${n}`, dt, T3],
    );
    await q(`INSERT INTO filing_document (rcept_no, status) VALUES ($1, 'fetched')`, [no]);
  }
  const rep = (no: string, n: number) =>
    q(
      `INSERT INTO report (rcept_no, corp_code, fiscal_period, is_current, index_status, discovered_at, updated_at)
       VALUES ($1, $2, '2025.12', true, 'queued', $3, $3)`,
      [no, code(n), T3],
    );
  await rep(X_INDEXING, 2);
  await rep(X_FAILED_DOC, 3);
  const idOf = async (no: string) =>
    Number((await q<{ id: string }>(`SELECT id FROM report WHERE rcept_no = $1`, [no]))[0]!.id);
  const chunk = (reportId: number, no: number, embedded: boolean) =>
    q(
      `INSERT INTO report_chunk (report_id, chunk_no, file_name, start_seq, end_seq, heading_path, body,
                                 embedding, embedding_model, embedded_at)
       VALUES ($1::bigint, $2::int, 'a.xml', $2::int, $2::int, ARRAY['I. 회사의 개요'], '본문 ' || $2::text,
               ${embedded ? ZERO_VECTOR : 'NULL'}, ${embedded ? `'bge-m3'` : 'NULL'}, ${embedded ? `'${T3}'::timestamptz` : 'NULL'})`,
      [reportId, no],
    );
  // ready (현재 V_REPORT): 청크 2개 + 임베딩 + 메타데이터 (report_ready_chk 충족)
  await q(
    `UPDATE report SET index_status = 'ready', chunk_count = 2, chunker_version = 1, embed_model = 'bge-m3', indexed_at = $2
     WHERE rcept_no = $1`,
    [V_REPORT, T3],
  );
  await chunk(await idOf(V_REPORT), 0, true);
  await chunk(await idOf(V_REPORT), 1, true);
  // 대체된 ready (H_SUPERSEDED): 이력으로 청크를 남긴다
  await q(
    `UPDATE report SET index_status = 'ready', chunk_count = 1, chunker_version = 1, embed_model = 'bge-m3', indexed_at = $2
     WHERE rcept_no = $1`,
    [H_SUPERSEDED, T3],
  );
  await chunk(await idOf(H_SUPERSEDED), 0, true);
  // indexing: 청크 3개 중 1개만 임베딩
  await q(
    `UPDATE report SET index_status = 'indexing', chunk_count = 3, chunker_version = 1 WHERE rcept_no = $1`,
    [X_INDEXING],
  );
  await chunk(await idOf(X_INDEXING), 0, true);
  await chunk(await idOf(X_INDEXING), 1, false);
  await chunk(await idOf(X_INDEXING), 2, false);
  // 색인 실패 코드 (롤백 후 queued) / 원문 수집 실패 코드 (롤백 후 그대로)
  await q(
    `UPDATE report SET index_status = 'failed', error_code = 'embedding_unavailable' WHERE rcept_no = $1`,
    [H_REPORT],
  );
  await q(
    `UPDATE report SET index_status = 'failed', error_code = 'dart_013' WHERE rcept_no = $1`,
    [X_FAILED_DOC],
  );
  // 작업: report.index (삭제 대상) 와 summary.generate 우선순위 10 (보존)
  await q(
    `INSERT INTO jobs (queue, status, dedupe_key, payload, priority) VALUES
       ('report.index', 'queued', 'report-index:1', '{"reportId":1}'::jsonb, 0),
       ('report.index', 'succeeded', NULL, '{"reportId":2}'::jsonb, 0),
       ('summary.generate', 'queued', 'summary:20260301000001', '{"rceptNo":"20260301000001"}'::jsonb, 10)`,
  );
  // 감사 기록 (append-only 라 0008 롤백 후에도 남는다)
  await q(
    `INSERT INTO admin_audit_log (occurred_at, actor, action, target, detail)
     VALUES ($1, 'admin', 'report.reindex', $2, '{"reportId":1}'::jsonb)`,
    [T3, H_REPORT],
  );
}

// P2-M3 시드 (0009 롤백 검증용): 질문 3건(ready·failed·queued), 답변 문장·qa_answer 인용·summary_bullet 인용,
// llm_call(qa_answer·filing_summary), qa.answer 작업(대기·완료)과 summary.generate 작업, qa 감사 기록
const QA_CALL_PURPOSE_ROWS = 2;
async function seed0009() {
  const reportId = Number(
    (await q<{ id: string }>(`SELECT id FROM report WHERE rcept_no = $1`, [V_REPORT]))[0]!.id,
  );
  await q(
    `INSERT INTO llm_call (called_at, kst_date, purpose, rcept_no, provider, model, status)
     VALUES ($1, '2026-03-01', 'qa_answer', $2, 'mock', 'mock', 'succeeded'),
            ($1, '2026-03-01', 'qa_answer', $2, 'mock', 'mock', 'failed'),
            ($1, '2026-03-01', 'filing_summary', $3, 'mock', 'mock', 'succeeded')`,
    [T3, V_REPORT, E_EVENT],
  );
  const callId = async (n: number) =>
    Number(
      (
        await q<{ id: string }>(
          `SELECT id FROM llm_call WHERE purpose = 'qa_answer' ORDER BY id OFFSET $1 LIMIT 1`,
          [n],
        )
      )[0]!.id,
    );
  const insertQ = async (
    status: string,
    over: { callId?: number | null; error?: string | null; done?: boolean } = {},
  ) =>
    Number(
      (
        await q<{ id: string }>(
          `INSERT INTO qa_question (report_id, question, status, error_class, llm_call_id, created_at, completed_at)
           VALUES ($1, '질문 ' || $2::text, $2, $3, $4, $5, $6) RETURNING id`,
          [
            reportId,
            status,
            over.error ?? null,
            over.callId ?? null,
            T3,
            over.done === false ? null : T3,
          ],
        )
      )[0]!.id,
    );
  const ready = await insertQ('ready', { callId: await callId(0) });
  await insertQ('failed', { callId: await callId(1), error: 'timeout' });
  await insertQ('queued', { done: false });
  const ans = Number(
    (
      await q<{ id: string }>(
        `INSERT INTO qa_answer (question_id, seq, text) VALUES ($1, 1, '답변 문장') RETURNING id`,
        [ready],
      )
    )[0]!.id,
  );
  await q(
    `INSERT INTO citation (owner_type, owner_id, rcept_no, file_name, para_id, char_start, char_end, quote)
     VALUES ('qa_answer', $1, $2, 'a.xml', 'p00000', 0, 2, '본문'),
            ('summary_bullet', $1, $3, 'a.xml', 'p00000', 0, 2, '본문')`,
    [ans, V_REPORT, E_EVENT],
  );
  await q(
    `INSERT INTO jobs (queue, status, dedupe_key, payload, priority) VALUES
       ('qa.answer', 'queued', 'qa-answer:3', '{"questionId":3}'::jsonb, 20),
       ('qa.answer', 'succeeded', NULL, '{"questionId":1}'::jsonb, 20)`,
  );
  await q(
    `INSERT INTO admin_audit_log (occurred_at, actor, action, target, detail)
     VALUES ($1, 'admin', 'qa.ask', $2, '{"questionId":1}'::jsonb)`,
    [T3, V_REPORT],
  );
}

async function seed0007() {
  const cols = `(rcept_no, corp_code, corp_name, report_nm, base_report_nm, category, classifier_version, rcept_dt, first_seen_at, raw, origin, is_backfill)`;
  const addFiling = (no: string, origin: 'list' | 'report_discovery', rceptDt: string) =>
    q(
      `INSERT INTO filing ${cols} VALUES ($1, $2, '회사1', '사업보고서 (2024.12)', '사업보고서', 'periodic_report', 1, $3, $4, '{}'::jsonb, $5, true)`,
      [no, code(1), rceptDt, T3, origin],
    );
  await addFiling(H_REPORT, 'report_discovery', '2025-03-10');
  await addFiling(H_SUPERSEDED, 'report_discovery', '2024-03-12');
  await addFiling(H_WITH_ALERT, 'report_discovery', '2025-03-11');
  await addFiling(H_WITH_DOC, 'report_discovery', '2025-03-12');
  await addFiling(V_REPORT, 'list', '2026-03-10');
  await q(
    `INSERT INTO alert (rcept_no, corp_code, category, created_at) VALUES ($1, $2, 'periodic_report', $3)`,
    [H_WITH_ALERT, code(1), T3],
  );
  const doc = async (no: string, withParagraphs: boolean) => {
    await q(`INSERT INTO filing_document (rcept_no, status) VALUES ($1, 'fetched')`, [no]);
    if (!withParagraphs) return;
    await q(
      `INSERT INTO document_file (rcept_no, file_name, seq, encoding, text_sha256, char_count) VALUES ($1, 'a.xml', 0, 'utf-8', $2, 3)`,
      [no, 'a'.repeat(64)],
    );
    await q(
      `INSERT INTO document_paragraph (rcept_no, file_name, para_id, seq, kind, text, char_start, char_end) VALUES ($1, 'a.xml', 'p00000', 0, 'para', '본문', 0, 2)`,
      [no],
    );
  };
  for (const no of [H_REPORT, H_SUPERSEDED, H_WITH_DOC, V_REPORT, E_EVENT]) await doc(no, true);
  await q(`INSERT INTO filing_summary (rcept_no, status, created_at) VALUES ($1, 'ready', $2)`, [
    E_EVENT,
    T3,
  ]);
  const rep = (no: string, period: string, current: boolean, status: string) =>
    q(
      `INSERT INTO report (rcept_no, corp_code, fiscal_period, is_current, index_status, discovered_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $6)`,
      [no, code(1), period, current, status, T3],
    );
  await rep(H_REPORT, '2024.12', true, 'queued');
  await rep(H_SUPERSEDED, '2023.12', false, 'waiting_source');
  await rep(V_REPORT, '2025.12', true, 'queued');
  await q(
    `INSERT INTO report_discovery_state (corp_code, last_attempt_at, last_success_at) VALUES ($1, $2, $2)`,
    [code(1), T3],
  );
  await q(
    `INSERT INTO jobs (queue, status, dedupe_key, payload) VALUES
       ('report.discover', 'queued', $1, $2::jsonb),
       ('report.discover', 'succeeded', NULL, $2::jsonb),
       ('document.fetch', 'queued', $3, $4::jsonb)`,
    [
      `report-discover:${code(1)}`,
      JSON.stringify({ corpCode: code(1) }),
      `document:${V_REPORT}`,
      JSON.stringify({ rceptNo: V_REPORT }),
    ],
  );
  await q(
    `INSERT INTO api_call_ledger (called_at, kst_date, endpoint, purpose, http_status, dart_status, duration_ms)
     VALUES ($1, '2026-03-01', 'list.json', 'report_discovery', 200, '000', 1)`,
    [T3],
  );
}

/** 0011 시드: 재무 주요계정·적재 상태, fin.bulk_load 작업(대기), fin_bulk 원장 행 */
async function seed0011() {
  await q(
    `INSERT INTO fin_key_account (corp_code, bsns_year, reprt_code, fs_div, account_key, sj_div, account_nm, ord,
                                  currency, rcept_no, thstrm_dt, period_start, period_end, thstrm_amount, updated_at)
     VALUES ($1, 2025, '11011', 'CFS', 'total_assets', 'BS', '자산총계', 1, 'KRW', '20260301000099',
             '2025.12.31 현재', NULL, '2025-12-31', 123456789012, $2),
            ($1, 2025, '11011', 'CFS', 'revenue', 'IS', '매출액', 30, 'KRW', '20260301000099',
             '2025.01.01 ~ 2025.12.31', '2025-01-01', '2025-12-31', NULL, $2)`,
    [code(1), T3],
  );
  await q(
    `INSERT INTO fin_load_period (bsns_year, reprt_code, status, pass_started_at, last_attempt_at, updated_at)
     VALUES (2025, '11011', 'completed', $1, $1, $1)`,
    [T3],
  );
  await q(
    `INSERT INTO jobs (queue, status, dedupe_key, payload) VALUES ('fin.bulk_load', 'queued', 'fin.bulk_load', '{"reason":"manual"}'::jsonb)`,
  );
  await q(
    `INSERT INTO api_call_ledger (called_at, kst_date, endpoint, purpose, http_status, dart_status, duration_ms)
     VALUES ($1, '2026-03-01', 'fnlttMultiAcnt.json', 'fin_bulk', 200, '000', 1)`,
    [T3],
  );
}

/** 0012 시드: 전체 재무제표 스냅숏·원본, fin.fetch_full 작업(대기), fin_full 원장 행 */
async function seed0012() {
  await q(
    `INSERT INTO fin_full_statement (corp_code, bsns_year, reprt_code, fs_div, status, rcept_no, currency, rows,
                                     row_count, main_row_count, fetched_at, attempted_at, updated_at)
     VALUES ($1, 2025, '11011', 'CFS', 'ok', '20260301000099', 'KRW',
             '[{"sj":"BS","id":"ifrs-full_Assets","nm":"자산총계","detail":"-","ord":1,"amt":"123456789012"}]'::jsonb,
             1, 1, $2, $2, $2),
            ($1, 2025, '11011', 'OFS', 'no_data', NULL, NULL, '[]'::jsonb, 0, 0, NULL, $2, $2)`,
    [code(1), T3],
  );
  await q(
    `INSERT INTO fin_raw_statement (corp_code, bsns_year, reprt_code, fs_div, rcept_no, body, body_bytes, first_seen_at, last_seen_at)
     VALUES ($1, 2025, '11011', 'CFS', '20260301000099', '{"status":"000","list":[]}'::jsonb, 25, $2, $2)`,
    [code(1), T3],
  );
  await q(
    `INSERT INTO jobs (queue, status, dedupe_key, payload) VALUES ('fin.fetch_full', 'queued', 'fin.fetch_full:' || $1::text, '{"reason":"manual"}'::jsonb)`,
    [code(1)],
  );
  await q(
    `INSERT INTO api_call_ledger (called_at, kst_date, endpoint, purpose, corp_code, http_status, dart_status, duration_ms)
     VALUES ($1, '2026-03-01', 'fnlttSinglAcntAll.json', 'fin_full', $2, 200, '000', 1)`,
    [T3, code(1)],
  );
}

/** 0013 시드: 지분 테이블 7개 행, ownership.refresh 작업(대기), system_state ownership_run·다른 키, ownership 원장 행 */
async function seed0013() {
  const R = '20260301000123';
  await q(
    `INSERT INTO own_source_state (corp_code, source, status, row_count, fetched_at, attempted_at, updated_at)
     VALUES ($1, 'majorstock', 'ok', 1, $2, $2, $2)`,
    [code(1), T3],
  );
  await q(
    `INSERT INTO own_major_holding (corp_code, rcept_no, rcept_dt, repror, repror_key, stkqy, stkrt, raw, first_seen_at, updated_at)
     VALUES ($1, $3, '2026-03-01', '홍길동', '홍길동', 9007199254740993, 12.3400, '{"stkrt":"12.3400"}'::jsonb, $2, $2)`,
    [code(1), T3, R],
  );
  await q(
    `INSERT INTO own_filing_meta (corp_code, rcept_no, rcept_dt, report_nm, base_report_nm, is_amendment, first_seen_at, updated_at)
     VALUES ($1, $3, '2026-03-01', '주식등의대량보유상황보고서', '주식등의대량보유상황보고서', false, $2, $2)`,
    [code(1), T3, R],
  );
  await q(
    `INSERT INTO own_period_report (corp_code, source, bsns_year, reprt_code, status, rcept_no, row_count, content_sha256, fetched_at, attempted_at, updated_at)
     VALUES ($1, 'hyslr', 2025, '11011', 'ok', $3, 1, repeat('a', 64), $2, $2, $2)`,
    [code(1), T3, R],
  );
  await q(
    `INSERT INTO own_holder (corp_code, bsns_year, reprt_code, seq, rcept_no, nm, nm_key, is_total, raw)
     VALUES ($1, 2025, '11011', 0, $2, '홍길동', '홍길동', false, '{}'::jsonb)`,
    [code(1), R],
  );
  await q(
    `INSERT INTO own_holder_change (corp_code, bsns_year, reprt_code, seq, rcept_no, raw)
     VALUES ($1, 2025, '11011', 0, $2, '{}'::jsonb)`,
    [code(1), R],
  );
  await q(
    `INSERT INTO own_share_total (corp_code, bsns_year, reprt_code, seq, rcept_no, se, raw)
     VALUES ($1, 2025, '11011', 0, $2, '보통주', '{}'::jsonb)`,
    [code(1), R],
  );
  await q(
    `INSERT INTO jobs (queue, status, dedupe_key, payload) VALUES ('ownership.refresh', 'queued', 'ownership.refresh:' || $1::text, '{"reason":"manual"}'::jsonb)`,
    [code(1)],
  );
  await q(
    `INSERT INTO system_state (key, value, updated_at) VALUES ('ownership_run', '{"outcome":"completed"}'::jsonb, $1), ('rb_keep', '{"x":1}'::jsonb, $1)`,
    [T3],
  );
  await q(
    `INSERT INTO api_call_ledger (called_at, kst_date, endpoint, purpose, corp_code, http_status, dart_status, duration_ms)
     VALUES ($1, '2026-03-01', 'majorstock.json', 'ownership', $2, 200, '000', 1)`,
    [T3, code(1)],
  );
}

const OWN_TABLES = [
  'own_source_state',
  'own_major_holding',
  'own_filing_meta',
  'own_period_report',
  'own_holder',
  'own_holder_change',
  'own_share_total',
] as const;

const count = async (table: string, where = 'true') =>
  Number((await q<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE ${where}`))[0]!.n);
const filingNos = async () =>
  (await q<{ rcept_no: string }>(`SELECT rcept_no FROM filing ORDER BY rcept_no`)).map(
    (r) => r.rcept_no,
  );

const MEMBERS = `SELECT id, corp_code, effective_from, effective_to, backfill_status, created_by FROM workspace_member ORDER BY id`;
const FLAGS = `SELECT id, large_holding_alert FROM workspace_member ORDER BY id`;
const ALERTS = `SELECT id, rcept_no, corp_code, category, created_at, read_at FROM alert ORDER BY id`;
const COUNTS = `SELECT (SELECT count(*)::int FROM alert) AS alerts, (SELECT count(*)::int FROM jobs) AS jobs`;
const indexDef = async (name: string) =>
  (await q<{ indexdef: string }>(`SELECT indexdef FROM pg_indexes WHERE indexname = $1`, [name]))[0]
    ?.indexdef ?? null;
const exists = async (name: string) =>
  (await q<{ r: string | null }>(`SELECT to_regclass($1)::text AS r`, [`public.${name}`]))[0]!.r !==
  null;
const hasExtension = async (name: string) =>
  (await q(`SELECT 1 FROM pg_extension WHERE extname = $1`, [name])).length === 1;
const migrationRows = () =>
  q<{ id: string; hash: string; created_at: string }>(
    `SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id`,
  );

describe('H10: DATA_MODEL.md 롤백 블록 (문서와 저널의 일치)', () => {
  it('열 마커 뒤에 sql 펜스가 있다', () => {
    expect(extractBlock(doc, '<!-- test:rollback-0013 -->')).toContain('BEGIN;');
    expect(extractBlock(doc, '<!-- test:rollback-0012 -->')).toContain('BEGIN;');
    expect(extractBlock(doc, '<!-- test:rollback-0011 -->')).toContain('BEGIN;');
    expect(extractBlock(doc, '<!-- test:rollback-0010 -->')).toContain('BEGIN;');
    expect(extractBlock(doc, '<!-- test:rollback-0009 -->')).toContain('BEGIN;');
    expect(extractBlock(doc, '<!-- test:rollback-0008 -->')).toContain('BEGIN;');
    expect(extractBlock(doc, '<!-- test:rollback-0007 -->')).toContain('BEGIN;');
    expect(extractBlock(doc, '<!-- test:rollback-0004 -->')).toContain('BEGIN;');
    expect(extractBlock(doc, '<!-- test:rollback-0005 -->')).toContain('BEGIN;');
    expect(extractBlock(doc, '<!-- test:rollback-0006 -->')).toContain('BEGIN;');
  });

  it('0013 블록의 created_at 값이 저널 0013 when 과 같고 max(id) 방식이 아니며 자리표시자가 없다 (P4-22)', async () => {
    const sql13 = extractBlock(doc, '<!-- test:rollback-0013 -->');
    expect(sql13).toContain(`created_at = ${await journalWhen('0013_p4_ownership')}`);
    expect(sql13).not.toMatch(/max\s*\(\s*id\s*\)/i);
    expect(sql13).not.toMatch(/<[^>\n]*journal[^>\n]*>/i);
    // 0013 when 은 0012 when 보다 커야 migrator 가 되돌린 뒤 다시 적용한다
    expect(await journalWhen('0013_p4_ownership')).toBeGreaterThan(
      await journalWhen('0012_p3_fin_full_statement'),
    );
  });

  it('0013 블록은 ownership.refresh 작업·ownership_run 키와 지분 테이블 7개만 지우고 원장·다른 테이블은 건드리지 않으며 한 트랜잭션이다 (P4-22)', () => {
    const sql13 = extractBlock(doc, '<!-- test:rollback-0013 -->');
    expect(sql13).toContain(`DELETE FROM jobs WHERE queue = 'ownership.refresh';`);
    expect(sql13).toContain(`DELETE FROM system_state WHERE key = 'ownership_run';`);
    for (const t of OWN_TABLES) expect(sql13, t).toContain(`DROP TABLE "${t}";`);
    // 지분 테이블 7개 외에는 어떤 것도 지우지 않는다
    expect([...sql13.matchAll(/DROP\s+TABLE\s+"([a-z_]+)"/gi)].map((m) => m[1]!).sort()).toEqual(
      [...OWN_TABLES].sort(),
    );
    expect(sql13).not.toMatch(/DROP\s+(?!TABLE "own_)/i);
    expect(sql13).not.toMatch(/\b(UPDATE|TRUNCATE)\b/i);
    expect(sql13).not.toMatch(
      /DELETE\s+FROM\s+(?!jobs\b|system_state\b|drizzle\.__drizzle_migrations)/i,
    );
    // api_call_ledger·0012 테이블은 SQL 문으로 건드리지 않는다 (주석 설명은 허용)
    expect(sql13.replace(/--[^\n]*/g, '')).not.toMatch(
      /api_call_ledger|fin_full_statement|fin_raw_statement/,
    );
    expect(sql13.trim().startsWith('BEGIN;')).toBe(true);
    expect(sql13.trim().endsWith('COMMIT;')).toBe(true);
  });

  it('0012 블록의 created_at 값이 저널 0012 when 과 같고 max(id) 방식이 아니며 자리표시자가 없다 (P3-25 analog)', async () => {
    const sql12 = extractBlock(doc, '<!-- test:rollback-0012 -->');
    expect(sql12).toContain(`created_at = ${await journalWhen('0012_p3_fin_full_statement')}`);
    expect(sql12).not.toMatch(/max\s*\(\s*id\s*\)/i);
    expect(sql12).not.toMatch(/<[^>\n]*journal[^>\n]*>/i);
    // 0012 when 은 0011 when 보다 커야 migrator 가 되돌린 뒤 다시 적용한다
    expect(await journalWhen('0012_p3_fin_full_statement')).toBeGreaterThan(
      await journalWhen('0011_p3_fin_key_account'),
    );
  });

  it('0012 블록은 fin.fetch_full 작업과 두 전체 재무제표 테이블만 지우고 원장·0011 테이블은 건드리지 않으며 한 트랜잭션이다', () => {
    const sql12 = extractBlock(doc, '<!-- test:rollback-0012 -->');
    expect(sql12).toContain(`DELETE FROM jobs WHERE queue = 'fin.fetch_full';`);
    expect(sql12).toContain('DROP TABLE "fin_raw_statement";');
    expect(sql12).toContain('DROP TABLE "fin_full_statement";');
    expect(sql12).not.toMatch(/DROP\s+(?!TABLE "fin_(raw|full)_statement")/i);
    expect(sql12).not.toMatch(/\b(UPDATE|TRUNCATE)\b/i);
    expect(sql12).not.toMatch(/DELETE\s+FROM\s+(?!jobs\b|drizzle\.__drizzle_migrations)/i);
    // api_call_ledger·0011 테이블은 SQL 문으로 건드리지 않는다 (주석 설명은 허용)
    expect(sql12.replace(/--[^\n]*/g, '')).not.toMatch(
      /api_call_ledger|fin_key_account|fin_load_period/,
    );
    expect(sql12.trim().endsWith('COMMIT;')).toBe(true);
  });

  it('0011 블록의 created_at 값이 저널 0011 when 과 같고 max(id) 방식이 아니며 자리표시자가 없다 (P3-25)', async () => {
    const sql11 = extractBlock(doc, '<!-- test:rollback-0011 -->');
    expect(sql11).toContain(`created_at = ${await journalWhen('0011_p3_fin_key_account')}`);
    expect(sql11).not.toMatch(/max\s*\(\s*id\s*\)/i);
    expect(sql11).not.toMatch(/<[^>\n]*journal[^>\n]*>/i);
    // 0011 when 은 0010 when 보다 커야 migrator 가 되돌린 뒤 다시 적용한다
    expect(await journalWhen('0011_p3_fin_key_account')).toBeGreaterThan(
      await journalWhen('0010_p2_drop_chunk_trgm'),
    );
  });

  it('0011 블록은 fin.bulk_load 작업과 두 재무 테이블만 지우고 원장·다른 테이블은 건드리지 않으며 한 트랜잭션이다', () => {
    const sql11 = extractBlock(doc, '<!-- test:rollback-0011 -->');
    expect(sql11).toContain(`DELETE FROM jobs WHERE queue = 'fin.bulk_load';`);
    expect(sql11).toContain('DROP TABLE "fin_load_period";');
    expect(sql11).toContain('DROP TABLE "fin_key_account";');
    expect(sql11).not.toMatch(/DROP\s+(?!TABLE "fin_(load_period|key_account)")/i);
    expect(sql11).not.toMatch(/\b(UPDATE|TRUNCATE)\b/i);
    expect(sql11).not.toMatch(/DELETE\s+FROM\s+(?!jobs\b|drizzle\.__drizzle_migrations)/i);
    // api_call_ledger 는 SQL 문으로 건드리지 않는다 (주석 설명은 허용)
    expect(sql11.replace(/--[^\n]*/g, '')).not.toMatch(/api_call_ledger/);
    expect(sql11.trim().endsWith('COMMIT;')).toBe(true);
  });

  it('0010 블록의 created_at 값이 저널 0010 when 과 같고 max(id) 방식이 아니며 자리표시자가 없다', async () => {
    const sql10 = extractBlock(doc, '<!-- test:rollback-0010 -->');
    expect(sql10).toContain(`created_at = ${await journalWhen('0010_p2_drop_chunk_trgm')}`);
    expect(sql10).not.toMatch(/max\s*\(\s*id\s*\)/i);
    expect(sql10).not.toMatch(/<[^>\n]*journal[^>\n]*>/i);
    // 0010 when 은 0009 when 보다 커야 migrator 가 되돌린 뒤 다시 적용한다
    expect(await journalWhen('0010_p2_drop_chunk_trgm')).toBeGreaterThan(
      await journalWhen('0009_p2_qa'),
    );
  });

  it('0010 블록은 trgm GIN 인덱스만 복원하고 테이블·데이터·확장은 건드리지 않으며 한 트랜잭션이다', () => {
    const sql10 = extractBlock(doc, '<!-- test:rollback-0010 -->');
    expect(sql10).toContain(
      'CREATE INDEX "report_chunk_body_trgm_idx" ON "report_chunk" USING gin ("body" gin_trgm_ops);',
    );
    expect(sql10).not.toMatch(/DROP\s+(TABLE|EXTENSION)/i);
    expect(sql10).not.toMatch(/\b(UPDATE|TRUNCATE)\b/i);
    expect(sql10).not.toMatch(/DELETE\s+FROM\s+(?!drizzle\.__drizzle_migrations)/i);
    expect(sql10.trim().endsWith('COMMIT;')).toBe(true);
  });

  it('0009 블록의 created_at 값이 저널 0009 when 과 같고 max(id) 방식이 아니며 자리표시자가 없다', async () => {
    const sql9 = extractBlock(doc, '<!-- test:rollback-0009 -->');
    expect(sql9).toContain(`created_at = ${await journalWhen('0009_p2_qa')}`);
    expect(sql9).not.toMatch(/max\s*\(\s*id\s*\)/i);
    expect(sql9).not.toMatch(/<[^>\n]*journal[^>\n]*>/i);
    // 0009 when 은 0008 when 보다 커야 migrator 가 되돌린 뒤 다시 적용한다
    expect(await journalWhen('0009_p2_qa')).toBeGreaterThan(await journalWhen('0008_p2_chunks'));
  });

  it('0009 블록은 qa_answer 인용·qa_answer·qa_question·qa.answer 작업을 정리하고 llm_call·감사 기록은 건드리지 않으며 한 트랜잭션이다', () => {
    const sql9 = extractBlock(doc, '<!-- test:rollback-0009 -->');
    expect(sql9).toContain("DELETE FROM citation WHERE owner_type = 'qa_answer';");
    expect(sql9).toContain('DROP TABLE qa_answer;');
    expect(sql9).toContain('DROP TABLE qa_question;');
    expect(sql9).toContain("DELETE FROM jobs WHERE queue = 'qa.answer';");
    // 인용 → 자식 테이블 → 부모 테이블 순서 (qa_answer 가 qa_question 을 참조한다)
    expect(sql9.indexOf('DELETE FROM citation')).toBeLessThan(
      sql9.indexOf('DROP TABLE qa_answer;'),
    );
    expect(sql9.indexOf('DROP TABLE qa_answer;')).toBeLessThan(
      sql9.indexOf('DROP TABLE qa_question;'),
    );
    // 원장·감사 기록은 추가 전용이라 남긴다
    expect(sql9).not.toMatch(/llm_call/);
    expect(sql9).not.toMatch(/admin_audit_log/);
    expect(sql9).not.toMatch(/DROP EXTENSION/i);
    expect(sql9.trim().endsWith('COMMIT;')).toBe(true);
  });

  it('0008 블록의 created_at 값이 저널 0008 when 과 같고 max(id) 방식이 아니며 자리표시자가 없다', async () => {
    const sql8 = extractBlock(doc, '<!-- test:rollback-0008 -->');
    expect(sql8).toContain(`created_at = ${await journalWhen('0008_p2_chunks')}`);
    expect(sql8).not.toMatch(/max\s*\(\s*id\s*\)/i);
    expect(sql8).not.toMatch(/<[^>\n]*journal[^>\n]*>/i);
  });

  it('0008 블록은 report_chunk·색인 열·제약·report.index 작업을 정리하고 한 트랜잭션이다', () => {
    const sql8 = extractBlock(doc, '<!-- test:rollback-0008 -->');
    expect(sql8).toContain('DROP TABLE report_chunk;');
    expect(sql8).toContain('ALTER TABLE report DROP CONSTRAINT report_ready_chk;');
    expect(sql8).toContain('ALTER TABLE report DROP CONSTRAINT report_chunk_count_chk;');
    expect(sql8).toMatch(
      /DROP COLUMN chunk_count, DROP COLUMN chunker_version, DROP COLUMN embed_model, DROP COLUMN indexed_at/,
    );
    expect(sql8).toContain("DELETE FROM jobs WHERE queue = 'report.index';");
    // 0008 블록은 vector 확장을 지우지 않는다 (그건 0007 블록의 COMMIT 뒤 몫이다)
    expect(sql8).not.toMatch(/DROP EXTENSION/i);
    expect(sql8.trim().endsWith('COMMIT;')).toBe(true);
  });

  it('DATA_MODEL.md 가 롤백 순서를 0013 → 0012 → 0011 → 0010 → 0009 → 0008 → 0007 → 0006 → 0005 → 0004 로 안내한다', () => {
    expect(doc).toMatch(
      /0013\s*→\s*0012\s*→\s*0011\s*→\s*0010\s*→\s*0009\s*→\s*0008\s*→\s*0007\s*→\s*0006\s*→\s*0005\s*→\s*0004/,
    );
    // 옛 순서(0013 이 빠진 0012 로 시작하는 안내)가 남아 있지 않다
    expect(doc).not.toMatch(
      /(?<!0013\s*→\s*)0012\s*→\s*0011\s*→\s*0010\s*→\s*0009\s*→\s*0008\s*→\s*0007\s*→\s*0006\s*→\s*0005\s*→\s*0004/,
    );
    expect(doc).toMatch(
      /0012\s*→\s*0011\s*→\s*0010\s*→\s*0009\s*→\s*0008\s*→\s*0007\s*→\s*0006\s*→\s*0005\s*→\s*0004/,
    );
    // 옛 순서(0012 가 빠진 0011 로 시작하는 안내)가 남아 있지 않다
    expect(doc).not.toMatch(
      /(?<!0012\s*→\s*)0011\s*→\s*0010\s*→\s*0009\s*→\s*0008\s*→\s*0007\s*→\s*0006\s*→\s*0005\s*→\s*0004/,
    );
    // 옛 순서(0011 이 빠진 0010 으로 시작하는 안내, 0010 이 빠진 0009 로 시작하는 안내, 0009 가 빠진 0008 로 시작하는 안내, 0008 이 빠진 0007 로 시작하는 안내)가 남아 있지 않다
    expect(doc).not.toMatch(
      /(?<!0011\s*→\s*)0010\s*→\s*0009\s*→\s*0008\s*→\s*0007\s*→\s*0006\s*→\s*0005\s*→\s*0004/,
    );
    expect(doc).not.toMatch(
      /(?<!0010\s*→\s*)0009\s*→\s*0008\s*→\s*0007\s*→\s*0006\s*→\s*0005\s*→\s*0004/,
    );
    expect(doc).not.toMatch(/(?<!0009\s*→\s*)0008\s*→\s*0007\s*→\s*0006\s*→\s*0005\s*→\s*0004/);
    expect(doc).not.toMatch(/(?<!0008\s*→\s*)0007\s*→\s*0006\s*→\s*0005\s*→\s*0004/);
  });

  it('0007 블록의 created_at 값이 저널 0007 when 과 같고 max(id) 방식이 아니며 자리표시자가 없다', async () => {
    const sql7 = extractBlock(doc, '<!-- test:rollback-0007 -->');
    expect(sql7).toContain(`created_at = ${await journalWhen('0007_p2_reports')}`);
    expect(sql7).not.toMatch(/max\s*\(\s*id\s*\)/i);
    expect(sql7).not.toMatch(/<[^>\n]*journal[^>\n]*>/i);
  });

  it('0007 블록은 새 테이블·filing.origin·report.discover 작업을 정리하고 vector 확장은 COMMIT 뒤에 따로 지운다', () => {
    const sql7 = extractBlock(doc, '<!-- test:rollback-0007 -->');
    expect(sql7).toContain('DROP TABLE report;');
    expect(sql7).toContain('DROP TABLE report_discovery_state;');
    expect(sql7).toContain('ALTER TABLE filing DROP COLUMN origin;');
    expect(sql7).toContain("DELETE FROM jobs WHERE queue = 'report.discover';");
    expect(sql7.indexOf('COMMIT;')).toBeGreaterThan(-1);
    expect(sql7.indexOf('DROP EXTENSION IF EXISTS vector;')).toBeGreaterThan(
      sql7.indexOf('COMMIT;'),
    );
  });

  it('0006 블록의 created_at 값이 저널 0006 when 과 같고 max(id) 방식이 아니며 자리표시자가 없다', async () => {
    const sql6 = extractBlock(doc, '<!-- test:rollback-0006 -->');
    expect(sql6).toContain(`created_at = ${await journalWhen('0006_m6_indexes')}`);
    expect(sql6).not.toMatch(/max\s*\(\s*id\s*\)/i);
    expect(sql6).not.toMatch(/<[^>\n]*journal[^>\n]*>/i);
  });

  it('0005 블록에 자리표시자가 남아 있지 않고, created_at 값이 저널 0005 when 과 같다', async () => {
    const sql5 = extractBlock(doc, '<!-- test:rollback-0005 -->');
    expect(
      sql5.includes(PLACEHOLDER),
      `0005 롤백 SQL 에 자리표시자 ${PLACEHOLDER} 가 남아 있습니다. docs/DATA_MODEL.md 를 저널 when(${await journalWhen('0005_audit_rate_limit')})으로 갱신하세요`,
    ).toBe(false);
    expect(sql5).toContain(`created_at = ${await journalWhen('0005_audit_rate_limit')}`);
  });

  it('0004 블록의 created_at 값이 저널 0004 when 과 같고 max(id) 방식이 아니다', async () => {
    const sql4 = extractBlock(doc, '<!-- test:rollback-0004 -->');
    expect(sql4).toContain(`created_at = ${await journalWhen('0004_watchlist')}`);
    expect(sql4).not.toMatch(/max\s*\(\s*id\s*\)/i);
  });

  it('검증 후 제목에서 "미검증" 이 사라지고 테스트 경로가 적혀 있다 (문서 최종 갱신)', () => {
    expect(doc).not.toMatch(/### 000[456789] 수동 롤백 SQL[^\n]*미검증/);
    expect(doc).toContain('tests/integration/db/migration-rollback.test.ts');
  });
});

describe('H10: 0013 → 0012 → 0011 → 0010 → 0009 → 0008 → 0007 → 0006 → 0005 → 0004 롤백 SQL 을 그대로 실행한다', () => {
  let sql13: string;
  let sql12: string;
  let sql11: string;
  let sql10: string;
  let sql9: string;
  let sql8: string;
  let sql7: string;
  let sql4: string;
  let sql5: string;
  let sql6: string;
  let when4: number;
  let when5: number;
  let when6: number;
  let when7: number;
  let when8: number;
  let when9: number;
  let when10: number;
  let when11: number;
  let when12: number;
  let when13: number;
  let countsAfter13: Array<Record<string, unknown>>;
  let after13: {
    history: Array<{ id: string; hash: string; created_at: string }>;
    tables: Record<string, boolean>;
    ownJobs: number;
    otherJobs: number;
    runKey: number;
    otherStateKeys: string[];
    ownLedger: number;
    fullRows: number;
    corpRows: number;
  };
  let countsAfter12: Array<Record<string, unknown>>;
  let after12: {
    history: Array<{ id: string; hash: string; created_at: string }>;
    tables: { full: boolean; raw: boolean };
    fetchFullJobs: number;
    otherJobs: number;
    finFullLedger: number;
    keyAccountRows: number;
    loadPeriodRows: number;
    corpRows: number;
  };
  let countsAfter11: Array<Record<string, unknown>>;
  let after11: {
    history: Array<{ id: string; hash: string; created_at: string }>;
    tables: { account: boolean; period: boolean };
    finJobs: number;
    otherJobs: number;
    finLedger: number;
    corpRows: number;
  };
  let chunksBefore: Array<Record<string, unknown>>;
  let after10: {
    history: Array<{ id: string; hash: string; created_at: string }>;
    indexes: Array<{ indexname: string; indexdef: string }>;
    chunks: Array<Record<string, unknown>>;
    trgmExtension: boolean;
    corpNameIdx: boolean;
  };
  let countsBefore: Array<Record<string, unknown>>;
  let countsAfter9: Array<Record<string, unknown>>;
  let countsAfter8: Array<Record<string, unknown>>;
  let countsAfter7: Array<Record<string, unknown>>;
  let reportsBefore8: Array<{ rcept_no: string; index_status: string; error_code: string | null }>;
  let after9: {
    history: Array<{ id: string; hash: string; created_at: string }>;
    tables: { question: boolean; answer: boolean };
    qaCitations: number;
    summaryCitations: number;
    jobs: { qa: number; summary: number; summaryPriority: number | null; other: number };
    llmCalls: { qa: number; summary: number };
    audit: number;
    reportRows: number;
    indexes: number;
  };
  let after8: {
    history: Array<{ id: string; hash: string; created_at: string }>;
    chunkTable: boolean;
    reportColumns: string[];
    readyChk: number;
    countChk: number;
    reports: Array<{ rcept_no: string; index_status: string; error_code: string | null }>;
    jobs: { index: number; summary: number; summaryPriority: number | null };
    audit: number;
    vector: boolean;
    paragraphsAndDocs: number;
  };
  let filingsBefore7: string[];
  let after7: {
    history: Array<{ id: string; hash: string; created_at: string }>;
    tables: { report: boolean; state: boolean };
    originColumn: number;
    originConstraint: number;
    filings: string[];
    docs: {
      report: boolean;
      superseded: boolean;
      withDoc: boolean;
      visible: boolean;
      event: boolean;
    };
    paragraphs: { hidden: number; event: number };
    summaries: number;
    jobs: { discover: number; documentFetch: number; poll: number };
    ledger: number;
    alerts: number;
    vector: boolean;
    tempTable: boolean;
  };
  let membersBefore: Array<Record<string, unknown>>;
  let flagsBefore: Array<Record<string, unknown>>;
  let alertsBefore: Array<Record<string, unknown>>;
  let historyBefore: Array<{ id: string; hash: string; created_at: string }>;
  let after6: {
    indexes: { oldIdx: string | null; newAlertIdx: boolean; newJobsIdx: boolean };
    history: Array<{ id: string; hash: string; created_at: string }>;
    counts: Array<Record<string, unknown>>;
    auditTable: boolean;
    hasRole: number;
  };

  beforeAll(async () => {
    sql4 = extractBlock(doc, '<!-- test:rollback-0004 -->');
    sql5 = extractBlock(doc, '<!-- test:rollback-0005 -->');
    sql6 = extractBlock(doc, '<!-- test:rollback-0006 -->');
    sql7 = extractBlock(doc, '<!-- test:rollback-0007 -->');
    sql8 = extractBlock(doc, '<!-- test:rollback-0008 -->');
    sql13 = extractBlock(doc, '<!-- test:rollback-0013 -->');
    sql12 = extractBlock(doc, '<!-- test:rollback-0012 -->');
    sql11 = extractBlock(doc, '<!-- test:rollback-0011 -->');
    sql10 = extractBlock(doc, '<!-- test:rollback-0010 -->');
    sql9 = extractBlock(doc, '<!-- test:rollback-0009 -->');
    when4 = await journalWhen('0004_watchlist');
    when5 = await journalWhen('0005_audit_rate_limit');
    when6 = await journalWhen('0006_m6_indexes');
    when7 = await journalWhen('0007_p2_reports');
    when8 = await journalWhen('0008_p2_chunks');
    when9 = await journalWhen('0009_p2_qa');
    when10 = await journalWhen('0010_p2_drop_chunk_trgm');
    when11 = await journalWhen('0011_p3_fin_key_account');
    when12 = await journalWhen('0012_p3_fin_full_statement');
    when13 = await journalWhen('0013_p4_ownership');
    await recreateDbAtHead();
    await seed();
    await seed0007();
    await seed0008();
    await seed0009();
    await seed0011();
    await seed0012();
    await seed0013();
    countsBefore = await q(COUNTS);
    membersBefore = await q(MEMBERS);
    flagsBefore = await q(FLAGS);
    alertsBefore = await q(ALERTS);
    historyBefore = await migrationRows();
    expect(historyBefore).toHaveLength(14);
    expect(historyBefore.map((r) => Number(r.created_at))).toContain(when7);
    expect(historyBefore.map((r) => Number(r.created_at))).toContain(when8);
    // 0013 의 created_at 이 가장 크고 그 앞이 0012, 0011, 0010, 0009 다 (뒤 마이그레이션이어야 migrator 가 되돌린 뒤 다시 적용한다)
    expect(Number(historyBefore.at(-1)!.created_at)).toBe(when13);
    expect(Number(historyBefore.at(-2)!.created_at)).toBe(when12);
    expect(Number(historyBefore.at(-3)!.created_at)).toBe(when11);
    expect(Number(historyBefore.at(-4)!.created_at)).toBe(when10);
    expect(Number(historyBefore.at(-5)!.created_at)).toBe(when9);
    expect(when13).toBeGreaterThan(when12);
    expect(when12).toBeGreaterThan(when11);
    expect(when11).toBeGreaterThan(when10);
    expect(when10).toBeGreaterThan(when9);
    // 선행 확인: head(0013)에는 지분 테이블 7개와 시드 행, ownership.refresh 작업·ownership_run 키·ownership 원장 행이 있다
    for (const t of OWN_TABLES) {
      expect(await exists(t), t).toBe(true);
      expect(await count(t), t).toBe(1);
    }
    expect(await count('jobs', `queue = 'ownership.refresh'`)).toBe(1);
    expect(await count('system_state', `key = 'ownership_run'`)).toBe(1);
    expect(await count('system_state', `key = 'rb_keep'`)).toBe(1);
    expect(await count('api_call_ledger', `purpose = 'ownership'`)).toBe(1);
    // 선행 확인: head(0013)에는 전체 재무제표 테이블과 시드 행이 있다
    expect(await exists('fin_full_statement')).toBe(true);
    expect(await exists('fin_raw_statement')).toBe(true);
    expect(await count('fin_full_statement')).toBe(2);
    expect(await count('fin_raw_statement')).toBe(1);
    expect(await count('jobs', `queue = 'fin.fetch_full'`)).toBe(1);
    expect(await count('api_call_ledger', `purpose = 'fin_full'`)).toBe(1);
    // 선행 확인: head 에는 재무 테이블(0011)과 시드 행이 있다
    expect(await exists('fin_key_account')).toBe(true);
    expect(await exists('fin_load_period')).toBe(true);
    expect(await count('fin_key_account')).toBe(2);
    expect(await count('fin_load_period')).toBe(1);
    expect(await count('jobs', `queue = 'fin.bulk_load'`)).toBe(1);
    expect(await count('api_call_ledger', `purpose = 'fin_bulk'`)).toBe(1);
    expect(when9).toBeGreaterThan(when8);
    // 선행 확인: head(0010)에는 본문 trgm GIN 인덱스가 없고 pg_trgm·corp_name_trgm_idx 는 있다
    expect(await exists('report_chunk_body_trgm_idx')).toBe(false);
    expect(await hasExtension('pg_trgm')).toBe(true);
    expect(await exists('corp_name_trgm_idx')).toBe(true);
    chunksBefore = await q(
      `SELECT report_id, chunk_no, file_name, start_seq, end_seq, body FROM report_chunk ORDER BY report_id, chunk_no`,
    );
    expect(chunksBefore.length).toBeGreaterThan(0);
    expect(when8).toBeGreaterThan(when7);
    expect(await exists('report_chunk')).toBe(true);
    expect(await exists('qa_question')).toBe(true);
    expect(await exists('qa_answer')).toBe(true);
    // 선행 확인: 시드 전제 (질문 3건, 문장 1건, qa_answer 인용 1건, qa.answer 작업 2건, 질문 원장 2건)
    expect(await count('qa_question')).toBe(3);
    expect(await count('qa_answer')).toBe(1);
    expect(await count('citation', `owner_type = 'qa_answer'`)).toBe(1);
    expect(await count('jobs', `queue = 'qa.answer'`)).toBe(2);
    expect(await count('llm_call', `purpose = 'qa_answer'`)).toBe(QA_CALL_PURPOSE_ROWS);
    reportsBefore8 = await q(
      `SELECT rcept_no, index_status, error_code FROM report ORDER BY rcept_no`,
    );
    // 자리표시자가 남아 있으면 SQL 구문 오류로 조용히 어긋나지 않도록 여기서 명확히 실패시킨다
    expect(
      sql5.includes(PLACEHOLDER),
      `0005 롤백 SQL 에 ${PLACEHOLDER} 자리표시자가 남아 있습니다`,
    ).toBe(false);
    // 선행 확인: 롤백 전에는 새 테이블과 large_holding_alert 가 있다
    expect(await exists('admin_audit_log')).toBe(true);
    expect(await exists('rate_limit_bucket')).toBe(true);
    expect(flagsBefore.filter((f) => f.large_holding_alert === true)).toHaveLength(2);
    // 선행 확인: 롤백 전(head)에는 0006 인덱스가 있고 alert_created_idx 는 없다
    expect(await exists('jobs_dedupe_key_terminal_idx')).toBe(true);
    expect(await exists('alert_created_id_idx')).toBe(true);
    expect(await exists('alert_created_idx')).toBe(false);
    // 선행 확인: 롤백 전(head)에는 0007 객체와 vector 확장이 있다
    expect(await exists('report')).toBe(true);
    expect(await exists('report_discovery_state')).toBe(true);
    expect(await hasExtension('vector')).toBe(true);
    filingsBefore7 = await filingNos();
    expect(filingsBefore7).toHaveLength(12); // 알림 공시 5 + 0007 시드 5 + 0008 시드 2
    const reportRowsBefore9 = await count('report');
    // 0013 블록을 가장 먼저 실행해 그 시점의 상태를 따로 기록한다 (이후 0012 …)
    await runBlock(sql13);
    after13 = {
      history: await migrationRows(),
      tables: Object.fromEntries(
        await Promise.all(OWN_TABLES.map(async (t) => [t, await exists(t)])),
      ),
      ownJobs: await count('jobs', `queue = 'ownership.refresh'`),
      otherJobs: await count('jobs', `queue <> 'ownership.refresh'`),
      runKey: await count('system_state', `key = 'ownership_run'`),
      otherStateKeys: (await q<{ key: string }>(`SELECT key FROM system_state ORDER BY key`)).map(
        (r) => r.key,
      ),
      ownLedger: await count('api_call_ledger', `purpose = 'ownership'`),
      fullRows: await count('fin_full_statement'),
      corpRows: await count('corp'),
    };
    countsAfter13 = await q(COUNTS);
    // 0012 블록을 이어서 실행해 그 시점의 상태를 따로 기록한다 (이후 0011, 0010, 0009, 0008, 0007, 0006, 0005, 0004 순서)
    await runBlock(sql12);
    after12 = {
      history: await migrationRows(),
      tables: { full: await exists('fin_full_statement'), raw: await exists('fin_raw_statement') },
      fetchFullJobs: await count('jobs', `queue = 'fin.fetch_full'`),
      otherJobs: await count('jobs', `queue <> 'fin.fetch_full'`),
      finFullLedger: await count('api_call_ledger', `purpose = 'fin_full'`),
      keyAccountRows: await count('fin_key_account'),
      loadPeriodRows: await count('fin_load_period'),
      corpRows: await count('corp'),
    };
    countsAfter12 = await q(COUNTS);
    // 0011 블록을 이어서 실행해 그 시점의 상태를 따로 기록한다
    await runBlock(sql11);
    after11 = {
      history: await migrationRows(),
      tables: { account: await exists('fin_key_account'), period: await exists('fin_load_period') },
      finJobs: await count('jobs', `queue = 'fin.bulk_load'`),
      otherJobs: await count('jobs', `queue <> 'fin.bulk_load'`),
      finLedger: await count('api_call_ledger', `purpose = 'fin_bulk'`),
      corpRows: await count('corp'),
    };
    countsAfter11 = await q(COUNTS);
    // 0010 블록을 이어서 실행해 그 시점의 상태를 따로 기록한다
    await runBlock(sql10);
    after10 = {
      history: await migrationRows(),
      indexes: await q<{ indexname: string; indexdef: string }>(
        `SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'report_chunk' ORDER BY indexname`,
      ),
      chunks: await q(
        `SELECT report_id, chunk_no, file_name, start_seq, end_seq, body FROM report_chunk ORDER BY report_id, chunk_no`,
      ),
      trgmExtension: await hasExtension('pg_trgm'),
      corpNameIdx: await exists('corp_name_trgm_idx'),
    };
    // 0009 블록을 이어서 실행해 그 시점의 상태를 따로 기록한다
    await runBlock(sql9);
    after9 = {
      history: await migrationRows(),
      tables: { question: await exists('qa_question'), answer: await exists('qa_answer') },
      qaCitations: await count('citation', `owner_type = 'qa_answer'`),
      summaryCitations: await count('citation', `owner_type = 'summary_bullet'`),
      jobs: {
        qa: await count('jobs', `queue = 'qa.answer'`),
        summary: await count('jobs', `queue = 'summary.generate'`),
        summaryPriority:
          (
            await q<{ priority: number }>(
              `SELECT priority FROM jobs WHERE queue = 'summary.generate' LIMIT 1`,
            )
          )[0]?.priority ?? null,
        other: await count(
          'jobs',
          `queue NOT IN ('qa.answer', 'summary.generate', 'report.index')`,
        ),
      },
      llmCalls: {
        qa: await count('llm_call', `purpose = 'qa_answer'`),
        summary: await count('llm_call', `purpose = 'filing_summary'`),
      },
      audit: await count('admin_audit_log', `action = 'qa.ask'`),
      reportRows: reportRowsBefore9,
      indexes: await count(
        'pg_indexes',
        `indexname IN ('qa_question_pending_uq', 'qa_question_llm_call_uq', 'qa_answer_question_seq_uq')`,
      ),
    };
    countsAfter9 = await q(COUNTS);
    // 0008 블록을 실행해 그 시점의 상태를 따로 기록한다 (이후 0007, 0006, 0005, 0004 순서)
    await runBlock(sql8);
    after8 = {
      history: await migrationRows(),
      chunkTable: await exists('report_chunk'),
      reportColumns: (
        await q<{ column_name: string }>(
          `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='report'`,
        )
      ).map((c) => c.column_name),
      readyChk: await count('pg_constraint', `conname = 'report_ready_chk'`),
      countChk: await count('pg_constraint', `conname = 'report_chunk_count_chk'`),
      reports: await q(`SELECT rcept_no, index_status, error_code FROM report ORDER BY rcept_no`),
      jobs: {
        index: await count('jobs', `queue = 'report.index'`),
        summary: await count('jobs', `queue = 'summary.generate'`),
        summaryPriority:
          (
            await q<{ priority: number }>(
              `SELECT priority FROM jobs WHERE queue = 'summary.generate' LIMIT 1`,
            )
          )[0]?.priority ?? null,
      },
      audit: await count('admin_audit_log', `action = 'report.reindex'`),
      vector: await hasExtension('vector'),
      paragraphsAndDocs: await count('filing_document'),
    };
    countsAfter8 = await q(COUNTS);
    // 0007 블록을 실행해 그 시점의 상태를 따로 기록한다 (이후 0006, 0005, 0004 순서)
    await runBlock(sql7);
    after7 = {
      history: await migrationRows(),
      tables: { report: await exists('report'), state: await exists('report_discovery_state') },
      originColumn: await count(
        'information_schema.columns',
        `table_schema='public' AND table_name='filing' AND column_name='origin'`,
      ),
      originConstraint: await count('pg_constraint', `conname = 'filing_origin_chk'`),
      filings: await filingNos(),
      docs: {
        report: (await count('filing_document', `rcept_no = '${H_REPORT}'`)) > 0,
        superseded: (await count('filing_document', `rcept_no = '${H_SUPERSEDED}'`)) > 0,
        withDoc: (await count('filing_document', `rcept_no = '${H_WITH_DOC}'`)) > 0,
        visible: (await count('filing_document', `rcept_no = '${V_REPORT}'`)) > 0,
        event: (await count('filing_document', `rcept_no = '${E_EVENT}'`)) > 0,
      },
      paragraphs: {
        hidden: await count(
          'document_paragraph',
          `rcept_no IN ('${H_REPORT}', '${H_SUPERSEDED}', '${V_REPORT}')`,
        ),
        event: await count('document_paragraph', `rcept_no = '${E_EVENT}'`),
      },
      summaries: await count('filing_summary'),
      jobs: {
        discover: await count('jobs', `queue = 'report.discover'`),
        documentFetch: await count('jobs', `queue = 'document.fetch'`),
        poll: await count('jobs', `queue = 'poll.run'`),
      },
      ledger: await count('api_call_ledger', `purpose = 'report_discovery'`),
      alerts: await count('alert'),
      vector: await hasExtension('vector'),
      tempTable: await exists('_r7'),
    };
    countsAfter7 = await q(COUNTS);
    // 0006 블록을 실행해 그 시점의 상태를 따로 기록한다 (이후 0005, 0004 순서)
    await runBlock(sql6);
    after6 = {
      indexes: {
        oldIdx: await indexDef('alert_created_idx'),
        newAlertIdx: await exists('alert_created_id_idx'),
        newJobsIdx: await exists('jobs_dedupe_key_terminal_idx'),
      },
      history: await migrationRows(),
      counts: await q(COUNTS),
      // 0005·0004 의 객체는 아직 그대로다 (0006 블록은 인덱스와 0006 이력만 건드린다)
      auditTable: await exists('admin_audit_log'),
      hasRole: (
        await q<{ column_name: string }>(
          `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='workspace_member' AND column_name='large_holding_alert'`,
        )
      ).length,
    };
    await runBlock(sql5);
    await runBlock(sql4);
  });

  it('0011: fin_key_account·fin_load_period 가 삭제되고 fin.bulk_load 작업만 지워진다 (다른 작업·회사 행은 그대로)', () => {
    expect(after11.tables).toEqual({ account: false, period: false });
    expect(after11.finJobs).toBe(0);
    expect(after11.otherJobs).toBe(
      Number((countsBefore[0] as { jobs: number }).jobs) - 3, // 시드한 ownership.refresh·fin.fetch_full·fin.bulk_load 1건씩만 줄었다
    );
    expect(countsAfter11).toEqual([
      {
        alerts: (countsBefore[0] as { alerts: number }).alerts,
        jobs: (countsBefore[0] as { jobs: number }).jobs - 3,
      },
    ]);
    expect(after11.corpRows).toBe(8);
  });

  it('0011: api_call_ledger 의 fin_bulk 행은 롤백해도 남는다 (추가 전용, 이전 코드에 무해)', () => {
    expect(after11.finLedger).toBe(1);
  });

  it('0013: 지분 테이블 7개가 삭제되고 ownership.refresh 작업·ownership_run 키만 지워진다 (다른 작업·다른 system_state 키·회사·0012 행은 그대로)', () => {
    for (const t of OWN_TABLES) expect(after13.tables[t], t).toBe(false);
    expect(after13.ownJobs).toBe(0);
    expect(after13.runKey).toBe(0);
    expect(after13.otherStateKeys).toContain('rb_keep');
    expect(after13.otherStateKeys).not.toContain('ownership_run');
    expect(after13.otherJobs).toBe(Number((countsBefore[0] as { jobs: number }).jobs) - 1); // 시드한 ownership.refresh 1건만 줄었다
    expect(countsAfter13).toEqual([
      {
        alerts: (countsBefore[0] as { alerts: number }).alerts,
        jobs: (countsBefore[0] as { jobs: number }).jobs - 1,
      },
    ]);
    expect(after13.corpRows).toBe(8);
    // 0012 테이블과 그 행은 0013 롤백이 건드리지 않는다
    expect(after13.fullRows).toBe(2);
  });

  it('0013: api_call_ledger 의 ownership 행은 롤백해도 남는다 (추가 전용, 이전 코드에 무해)', () => {
    expect(after13.ownLedger).toBe(1);
  });

  it('0013: 이력에서 0013 행(저널 when)만 지워진다', () => {
    expect(after13.history).toEqual(historyBefore.slice(0, 13));
    expect(after13.history.map((r) => Number(r.created_at))).not.toContain(when13);
    expect(after13.history.map((r) => Number(r.created_at))).toContain(when12);
  });

  it('0012: fin_full_statement·fin_raw_statement 가 삭제되고 fin.fetch_full 작업만 지워진다 (다른 작업·회사·0011 테이블 행은 그대로)', () => {
    expect(after12.tables).toEqual({ full: false, raw: false });
    expect(after12.fetchFullJobs).toBe(0);
    expect(after12.otherJobs).toBe(Number((countsBefore[0] as { jobs: number }).jobs) - 2); // 시드한 ownership.refresh·fin.fetch_full 1건씩만 줄었다
    expect(countsAfter12).toEqual([
      {
        alerts: (countsBefore[0] as { alerts: number }).alerts,
        jobs: (countsBefore[0] as { jobs: number }).jobs - 2,
      },
    ]);
    expect(after12.corpRows).toBe(8);
    // 0011 테이블과 그 행은 0012 롤백이 건드리지 않는다
    expect(after12.keyAccountRows).toBe(2);
    expect(after12.loadPeriodRows).toBe(1);
  });

  it('0012: api_call_ledger 의 fin_full 행은 롤백해도 남는다 (추가 전용, 이전 코드에 무해)', () => {
    expect(after12.finFullLedger).toBe(1);
  });

  it('0012: 이력에서 0012 행(저널 when)만 지워진다', () => {
    expect(after12.history).toEqual(historyBefore.slice(0, 12));
    expect(after12.history.map((r) => Number(r.created_at))).not.toContain(when12);
    expect(after12.history.map((r) => Number(r.created_at))).toContain(when11);
  });

  it('0011: 이력에서 0011 행(저널 when)만 지워진다', () => {
    expect(after11.history).toEqual(historyBefore.slice(0, 11));
    expect(after11.history.map((r) => Number(r.created_at))).not.toContain(when11);
    expect(after11.history.map((r) => Number(r.created_at))).toContain(when10);
  });

  it('0010: trgm GIN 인덱스(gin_trgm_ops)가 복원되고 기본 키 인덱스는 그대로다', () => {
    expect(after10.indexes.map((i) => i.indexname)).toEqual([
      'report_chunk_body_trgm_idx',
      'report_chunk_report_id_chunk_no_pk',
    ]);
    const trgm = after10.indexes.find((i) => i.indexname === 'report_chunk_body_trgm_idx')!;
    expect(trgm.indexdef).toMatch(/USING gin \(body gin_trgm_ops\)/);
  });

  it('0010: 청크 행은 한 글자도 바뀌지 않고 pg_trgm 확장·corp_name_trgm_idx 도 남는다', () => {
    expect(after10.chunks).toEqual(chunksBefore);
    expect(after10.trgmExtension).toBe(true);
    expect(after10.corpNameIdx).toBe(true);
  });

  it('0010: 이력에서 0010 행(저널 when)만 지워진다', () => {
    expect(after10.history).toEqual(historyBefore.slice(0, 10));
    expect(after10.history.map((r) => Number(r.created_at))).not.toContain(when10);
    expect(after10.history.map((r) => Number(r.created_at))).toContain(when9);
  });

  it('0009: qa_answer·qa_question 이 삭제되고 그 인덱스도 함께 사라진다 (report 행은 그대로)', () => {
    expect(after9.tables).toEqual({ question: false, answer: false });
    expect(after9.indexes).toBe(0);
    expect(after9.reportRows).toBeGreaterThan(0);
  });

  it("0009: owner_type 'qa_answer' 인용만 지워지고 summary_bullet 인용은 남는다", () => {
    expect(after9.qaCitations).toBe(0);
    expect(after9.summaryCitations).toBe(1);
  });

  it('0009: qa.answer 작업 2건(대기·완료)만 삭제되고 summary.generate 와 다른 작업은 그대로다', () => {
    expect(after9.jobs.qa).toBe(0);
    expect(after9.jobs.summary).toBe(1);
    expect(after9.jobs.summaryPriority).toBe(10);
    expect(after9.jobs.other).toBeGreaterThan(0);
    expect(countsAfter9).toEqual([
      {
        alerts: (countsBefore[0] as { alerts: number }).alerts,
        jobs: (countsAfter11[0] as { jobs: number }).jobs - 2,
      },
    ]);
  });

  it('0009: llm_call 원장(qa_answer 2건, filing_summary 1건)과 qa.ask 감사 기록은 롤백해도 남는다 (추가 전용)', () => {
    expect(after9.llmCalls).toEqual({ qa: QA_CALL_PURPOSE_ROWS, summary: 1 });
    expect(after9.audit).toBe(1);
  });

  it('0009: 이력에서 0009 행(저널 when)만 지워진다', () => {
    expect(after9.history).toEqual(historyBefore.slice(0, 9));
    expect(after9.history.map((r) => Number(r.created_at))).not.toContain(when9);
    expect(after9.history.map((r) => Number(r.created_at))).toContain(when8);
  });

  it('0008: report_chunk 가 삭제되고 report 의 색인 열 4개와 제약 2개가 사라진다 (vector 확장은 남는다)', () => {
    expect(after8.chunkTable).toBe(false);
    for (const col of ['chunk_count', 'chunker_version', 'embed_model', 'indexed_at']) {
      expect(after8.reportColumns, col).not.toContain(col);
    }
    // P2-M1 열은 그대로다
    expect(after8.reportColumns).toEqual(
      expect.arrayContaining(['id', 'rcept_no', 'corp_code', 'fiscal_period', 'is_current']),
    );
    expect(after8.readyChk).toBe(0);
    expect(after8.countChk).toBe(0);
    expect(after8.vector).toBe(true);
  });

  it('0008: 색인 결과(indexing·ready)와 색인 실패 코드 보고서는 queued(코드 없음)로, 원문 수집 실패 코드와 그 밖의 상태는 그대로다', () => {
    const before = new Map(reportsBefore8.map((r) => [r.rcept_no, r]));
    // 시드 전제: 0008 롤백 전에 네 가지 상태가 모두 있다
    expect(before.get(V_REPORT)).toMatchObject({ index_status: 'ready' });
    expect(before.get(H_SUPERSEDED)).toMatchObject({ index_status: 'ready' });
    expect(before.get(X_INDEXING)).toMatchObject({ index_status: 'indexing' });
    expect(before.get(H_REPORT)).toMatchObject({
      index_status: 'failed',
      error_code: 'embedding_unavailable',
    });
    expect(before.get(X_FAILED_DOC)).toMatchObject({
      index_status: 'failed',
      error_code: 'dart_013',
    });
    const after = new Map(after8.reports.map((r) => [r.rcept_no, r]));
    for (const no of [V_REPORT, H_SUPERSEDED, X_INDEXING, H_REPORT]) {
      expect(after.get(no), no).toEqual({ rcept_no: no, index_status: 'queued', error_code: null });
    }
    expect(after.get(X_FAILED_DOC)).toEqual({
      rcept_no: X_FAILED_DOC,
      index_status: 'failed',
      error_code: 'dart_013',
    });
    // 보고서 행 수는 그대로다 (색인 결과만 되돌린다)
    expect(after8.reports).toHaveLength(reportsBefore8.length);
  });

  it('0008: report.index 작업 2건(대기·완료)만 삭제되고 summary.generate(priority 10)·감사 기록·원문은 남는다', () => {
    expect(after8.jobs).toEqual({ index: 0, summary: 1, summaryPriority: 10 });
    expect(after8.audit).toBe(1);
    expect(after8.paragraphsAndDocs).toBeGreaterThan(0);
    expect(countsAfter8).toEqual([
      {
        alerts: (countsBefore[0] as { alerts: number }).alerts,
        jobs: (countsAfter9[0] as { jobs: number }).jobs - 2,
      },
    ]);
  });

  it('0008: 이력에서 0008 행(저널 when)만 지워진다', () => {
    expect(after8.history).toEqual(historyBefore.slice(0, 8));
    expect(after8.history.map((r) => Number(r.created_at))).not.toContain(when8);
  });

  it('0006: alert_created_idx 가 원래 정의(created_at DESC NULLS LAST)로 복원되고 새 인덱스 2개가 삭제된다', () => {
    expect(after6.indexes.oldIdx).toMatch(/CREATE INDEX alert_created_idx ON public\.alert/);
    expect(after6.indexes.oldIdx).toMatch(/created_at DESC NULLS LAST/);
    expect(after6.indexes.newAlertIdx).toBe(false);
    expect(after6.indexes.newJobsIdx).toBe(false);
  });

  it('0007: report·report_discovery_state 가 삭제되고 filing.origin 열과 제약이 사라진다', () => {
    expect(after7.tables).toEqual({ report: false, state: false });
    expect(after7.originColumn).toBe(0);
    expect(after7.originConstraint).toBe(0);
  });

  it('0007: 탐색으로만 들어온 숨은 공시(원문·알림이 없어진 것)와 보고서 원문·문단은 삭제된다', () => {
    // 삭제: 숨은 보고서와 대체된 이전 버전 (원문·문단은 CASCADE)
    expect(after7.filings).not.toContain(H_REPORT);
    expect(after7.filings).not.toContain(H_SUPERSEDED);
    expect(after7.docs.report).toBe(false);
    expect(after7.docs.superseded).toBe(false);
    expect(after7.paragraphs.hidden).toBe(0);
  });

  it('0007: 알림이 있거나 report 와 무관한 원문이 있는 숨은 공시, Phase 1 이 저장한 공시, 알림 공시의 원문·요약은 보존된다', () => {
    expect(after7.filings).toEqual(
      filingsBefore7.filter((no) => no !== H_REPORT && no !== H_SUPERSEDED),
    );
    expect(after7.filings).toEqual(expect.arrayContaining([H_WITH_ALERT, H_WITH_DOC, V_REPORT]));
    expect(after7.docs.withDoc).toBe(true); // report 행이 없던 문서는 건드리지 않는다
    expect(after7.docs.event).toBe(true);
    expect(after7.paragraphs.event).toBe(1);
    expect(after7.summaries).toBe(1);
    expect(after7.alerts).toBe(6); // 알림 5 + 숨은 공시에 붙은 알림 1 (삭제되지 않는다)
  });

  it('0007: Phase 1 이 저장한 사업보고서의 report 행과 원문(요약 없음)은 삭제되지만 공시는 남는다 (손실 있음)', () => {
    expect(after7.filings).toContain(V_REPORT);
    expect(after7.docs.visible).toBe(false);
  });

  it('0007: 작업은 report.discover 2건(대기·완료)만 줄고 알림 수는 그대로다', () => {
    expect(countsAfter7).toEqual([
      {
        alerts: (countsBefore[0] as { alerts: number }).alerts,
        jobs: (countsAfter8[0] as { jobs: number }).jobs - 2,
      },
    ]);
  });

  it('0007: report.discover 작업만 삭제되고 다른 작업(report 원문 document.fetch, poll.run)과 report_discovery 원장은 남는다', () => {
    expect(after7.jobs).toEqual({ discover: 0, documentFetch: 1, poll: 2 });
    expect(after7.ledger).toBe(1);
  });

  it('0007: 이력에서 0007 행(저널 when)만 지워지고 임시 테이블은 남지 않는다', () => {
    expect(after7.history).toEqual(historyBefore.slice(0, 7));
    expect(after7.history.map((r) => Number(r.created_at))).not.toContain(when7);
    expect(after7.tempTable).toBe(false);
  });

  it('0007: vector 확장은 COMMIT 뒤의 DROP EXTENSION 으로 삭제된다 (superuser 로 실행)', () => {
    expect(after7.vector).toBe(false);
  });

  it('0006: 데이터 손실이 없고 이력에서 0006 행(저널 when)만 지워진다', () => {
    expect(after6.counts).toEqual(countsAfter7);
    expect(after6.history).toEqual(historyBefore.slice(0, 6));
    expect(after6.history.map((r) => Number(r.created_at))).not.toContain(when6);
    expect(after6.auditTable).toBe(true); // 0005 객체는 그대로
    expect(after6.hasRole).toBe(1); // 0004 컬럼도 그대로
  });

  it('0005: 두 테이블이 삭제된다', async () => {
    expect(await exists('rate_limit_bucket')).toBe(false);
    expect(await exists('admin_audit_log')).toBe(false);
  });

  it('0004: large_holding_alert 가 사라지고 role 이 복원된다 (켜짐 → our, 꺼짐 → peer), 행은 모두 보존된다', async () => {
    const cols = (
      await q<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='workspace_member'`,
      )
    ).map((c) => c.column_name);
    expect(cols).not.toContain('large_holding_alert');
    expect(cols).toContain('role');
    const roles = await q<{ id: string; role: string }>(
      `SELECT id, role FROM workspace_member ORDER BY id`,
    );
    expect(roles).toEqual(
      flagsBefore.map((f) => ({ id: f.id, role: f.large_holding_alert ? 'our' : 'peer' })),
    );
    expect(
      await q(
        `SELECT id, corp_code, effective_from, effective_to, backfill_status, created_by FROM workspace_member ORDER BY id`,
      ),
    ).toEqual(membersBefore);
  });

  it('0004: workspace_member_role_chk / workspace_member_active_our_uq / alert_role_chk 가 복원된다', async () => {
    const constraints = (
      await q<{ conname: string }>(
        `SELECT conname FROM pg_constraint WHERE conrelid IN ('workspace_member'::regclass, 'alert'::regclass)`,
      )
    ).map((r) => r.conname);
    expect(constraints).toEqual(
      expect.arrayContaining(['workspace_member_role_chk', 'alert_role_chk']),
    );
    const idx = await q<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'workspace_member' AND indexname = 'workspace_member_active_our_uq'`,
    );
    expect(idx).toHaveLength(1);
    expect(idx[0]!.indexdef).toMatch(/UNIQUE/i);
    // role 제약이 실제로 동작한다
    await expect(
      pool.query(
        `INSERT INTO workspace_member (corp_code, role, effective_from, created_by) VALUES ($1, 'zzz', $2, 't')`,
        [code(6), T2],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('0004: alert.role_at_detection 은 NOT NULL 이고 감지 시점 멤버십의 역할로 복원된다 (없으면 peer)', async () => {
    const col = await q<{ is_nullable: string }>(
      `SELECT is_nullable FROM information_schema.columns WHERE table_schema='public' AND table_name='alert' AND column_name='role_at_detection'`,
    );
    expect(col).toEqual([{ is_nullable: 'NO' }]);
    const rows = await q<{ rcept_no: string; role_at_detection: string }>(
      `SELECT rcept_no, role_at_detection FROM alert ORDER BY rcept_no`,
    );
    expect(rows).toEqual([
      { rcept_no: H_WITH_ALERT, role_at_detection: 'our' }, // 0007 시드: 활성 켜짐 회사(1)의 알림
      { rcept_no: '20260101000003', role_at_detection: 'our' }, // 종료된 켜짐 이력 기간
      { rcept_no: '20260301000001', role_at_detection: 'our' },
      { rcept_no: '20260301000002', role_at_detection: 'peer' },
      { rcept_no: '20260301000004', role_at_detection: 'peer' },
      { rcept_no: '20260301000005', role_at_detection: 'peer' },
    ]);
    expect(
      await q(
        `SELECT id, rcept_no, corp_code, category, created_at, read_at FROM alert ORDER BY id`,
      ),
    ).toEqual(alertsBefore);
  });

  it('마이그레이션 이력에서 0004·0005·0006·0007·0008·0009·0010·0011·0012·0013 행만 지워진다 (앞의 4건은 그대로)', async () => {
    const after = await migrationRows();
    expect(after).toEqual(historyBefore.slice(0, 4));
    expect(after.map((r) => Number(r.created_at))).not.toContain(when13);
    expect(after.map((r) => Number(r.created_at))).not.toContain(when12);
    expect(after.map((r) => Number(r.created_at))).not.toContain(when11);
    expect(after.map((r) => Number(r.created_at))).not.toContain(when10);
    expect(after.map((r) => Number(r.created_at))).not.toContain(when9);
    expect(after.map((r) => Number(r.created_at))).not.toContain(when8);
    expect(after.map((r) => Number(r.created_at))).not.toContain(when7);
    expect(after.map((r) => Number(r.created_at))).not.toContain(when4);
    expect(after.map((r) => Number(r.created_at))).not.toContain(when5);
    expect(after.map((r) => Number(r.created_at))).not.toContain(when6);
  });

  it('migrator 를 다시 실행하면 0004·0005·0006·0007·0008·0009·0010·0011·0012·0013 이 깨끗하게 재적용되고 데이터 매핑이 같다', async () => {
    await runMigrations(throwawayUrl.toString(), MIGRATIONS_FOLDER);
    expect(await migrationRows()).toHaveLength(14);
    // 0013 재적용: 빈 지분 테이블 7개, 남겨 둔 ownership 원장 행·다른 system_state 키는 그대로, ownership.refresh 작업·ownership_run 키는 없다
    for (const t of OWN_TABLES) {
      expect(await exists(t), t).toBe(true);
      expect(await count(t), t).toBe(0);
    }
    expect(await count('jobs', `queue = 'ownership.refresh'`)).toBe(0);
    expect(await count('system_state', `key = 'ownership_run'`)).toBe(0);
    expect(await count('system_state', `key = 'rb_keep'`)).toBe(1);
    expect(await count('api_call_ledger', `purpose = 'ownership'`)).toBe(1);
    // 0012 재적용: 빈 전체 재무제표 테이블 2개, 남겨 둔 fin_full 원장 행은 그대로, fin.fetch_full 작업은 없다
    expect(await exists('fin_full_statement')).toBe(true);
    expect(await exists('fin_raw_statement')).toBe(true);
    expect(await count('fin_full_statement')).toBe(0);
    expect(await count('fin_raw_statement')).toBe(0);
    expect(await count('jobs', `queue = 'fin.fetch_full'`)).toBe(0);
    expect(await count('api_call_ledger', `purpose = 'fin_full'`)).toBe(1);
    // 0011 재적용: 빈 재무 테이블 2개, 남겨 둔 fin_bulk 원장 행은 그대로, fin.bulk_load 작업은 없다
    expect(await exists('fin_key_account')).toBe(true);
    expect(await exists('fin_load_period')).toBe(true);
    expect(await count('fin_key_account')).toBe(0);
    expect(await count('fin_load_period')).toBe(0);
    expect(await count('jobs', `queue = 'fin.bulk_load'`)).toBe(0);
    expect(await count('api_call_ledger', `purpose = 'fin_bulk'`)).toBe(1);
    // 0010 재적용: 본문 trgm GIN 인덱스는 다시 없고 pg_trgm·corp_name_trgm_idx 는 그대로다
    expect(await exists('report_chunk_body_trgm_idx')).toBe(false);
    expect(await hasExtension('pg_trgm')).toBe(true);
    expect(await exists('corp_name_trgm_idx')).toBe(true);
    // 0009 재적용: 빈 qa 테이블, 대기 질문 유니크 인덱스, 남겨 둔 llm_call 원장은 그대로
    expect(await exists('qa_question')).toBe(true);
    expect(await exists('qa_answer')).toBe(true);
    expect(await count('qa_question')).toBe(0);
    expect(await count('qa_answer')).toBe(0);
    expect(await exists('qa_question_pending_uq')).toBe(true);
    expect(await count('llm_call', `purpose = 'qa_answer'`)).toBe(QA_CALL_PURPOSE_ROWS);
    // 0008 재적용: 빈 report_chunk, report 색인 열은 새 보고서에서 null, ready 보장 제약이 다시 있다
    expect(await exists('report_chunk')).toBe(true);
    expect(await count('report_chunk')).toBe(0);
    expect(await count('pg_constraint', `conname = 'report_ready_chk'`)).toBe(1);
    expect(await count('pg_constraint', `conname = 'report_chunk_count_chk'`)).toBe(1);
    // 0008 이 만든 본문 trgm GIN 인덱스는 0010 이 다시 지운다 (위 0010 재적용 확인)
    // 0007 재적용: vector 확장, 새 테이블(비어 있음), filing.origin 은 기존 공시 모두 list
    expect(await hasExtension('vector')).toBe(true);
    expect(await exists('report')).toBe(true);
    expect(await exists('report_discovery_state')).toBe(true);
    expect(await count('report')).toBe(0);
    expect(await count('report_discovery_state')).toBe(0);
    expect(await count('filing', `origin = 'list'`)).toBe(after7.filings.length);
    expect(await filingNos()).toEqual(after7.filings);
    // 0006 인덱스 재적용: 새 인덱스 2개가 있고 옛 alert_created_idx 는 다시 사라진다. 데이터는 그대로
    expect(await exists('jobs_dedupe_key_terminal_idx')).toBe(true);
    expect(await exists('alert_created_id_idx')).toBe(true);
    expect(await exists('alert_created_idx')).toBe(false);
    expect(await q(COUNTS)).toEqual(countsAfter7);
    expect(await exists('admin_audit_log')).toBe(true);
    expect(await exists('rate_limit_bucket')).toBe(true);
    expect(await q(`SELECT count(*)::int AS n FROM admin_audit_log`)).toEqual([{ n: 0 }]);
    expect(await q(`SELECT count(*)::int AS n FROM rate_limit_bucket`)).toEqual([{ n: 0 }]);
    // 0004 매핑이 다시 성립한다: our → 켜짐, peer → 꺼짐 (롤백 전 값과 동일)
    expect(await q(FLAGS)).toEqual(flagsBefore);
    const cols = (
      await q<{ table_name: string; column_name: string }>(
        `SELECT table_name, column_name FROM information_schema.columns
          WHERE table_schema='public' AND table_name IN ('workspace_member','alert')`,
      )
    ).map((c) => `${c.table_name}.${c.column_name}`);
    expect(cols).not.toContain('workspace_member.role');
    expect(cols).not.toContain('alert.role_at_detection');
    expect(await q(ALERTS)).toEqual(alertsBefore);
  });
});

describe('H10: 부정 사례 — 활성 켜짐 2곳이면 0004 블록이 실패하고 스키마는 그대로', () => {
  it('유니크 인덱스에서 실패하고 트랜잭션이 롤백된다. 0006·0005 블록은 성공한 상태로 남는다', async () => {
    const sql4 = extractBlock(doc, '<!-- test:rollback-0004 -->');
    const sql5 = extractBlock(doc, '<!-- test:rollback-0005 -->');
    const sql6 = extractBlock(doc, '<!-- test:rollback-0006 -->');
    const sql7 = extractBlock(doc, '<!-- test:rollback-0007 -->');
    const sql8 = extractBlock(doc, '<!-- test:rollback-0008 -->');
    const sql9 = extractBlock(doc, '<!-- test:rollback-0009 -->');
    const sql10 = extractBlock(doc, '<!-- test:rollback-0010 -->');
    const sql11 = extractBlock(doc, '<!-- test:rollback-0011 -->');
    const sql12 = extractBlock(doc, '<!-- test:rollback-0012 -->');
    const sql13 = extractBlock(doc, '<!-- test:rollback-0013 -->');
    expect(
      sql5.includes(PLACEHOLDER),
      `0005 롤백 SQL 에 ${PLACEHOLDER} 자리표시자가 남아 있습니다`,
    ).toBe(false);
    await recreateDbAtHead();
    await q(
      `INSERT INTO corp (corp_code, corp_name) SELECT lpad(g::text, 8, '0'), '회사' || g FROM generate_series(1, 3) g`,
    );
    await q(
      `INSERT INTO workspace_member (corp_code, large_holding_alert, effective_from, created_by)
       VALUES ($1, true, $3, 'admin'), ($2, true, $3, 'admin')`,
      [code(1), code(2), T1],
    );
    await runBlock(sql13); // 0013 가장 먼저 (성공)
    expect(await exists('own_source_state')).toBe(false);
    await runBlock(sql12); // 이어서 0012 (성공)
    expect(await exists('fin_full_statement')).toBe(false);
    await runBlock(sql11); // 이어서 0011 (성공)
    expect(await exists('fin_key_account')).toBe(false);
    await runBlock(sql10); // 이어서 0010 (성공)
    expect(await exists('report_chunk_body_trgm_idx')).toBe(true);
    await runBlock(sql9); // 이어서 0009 (성공)
    expect(await exists('qa_question')).toBe(false);
    await runBlock(sql8); // 이어서 0008 (성공)
    expect(await exists('report_chunk')).toBe(false);
    await runBlock(sql7); // 이어서 0007 (성공)
    expect(await exists('report')).toBe(false);
    await runBlock(sql6); // 이어서 0006 (성공)
    expect(await exists('alert_created_idx')).toBe(true);
    await runBlock(sql5); // 이어서 0005 (성공)
    expect(await exists('rate_limit_bucket')).toBe(false);

    await expect(runBlock(sql4)).rejects.toMatchObject({ code: '23505' }); // 유니크 위반

    // 0004 블록의 변경은 하나도 남지 않는다
    const cols = (
      await q<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='workspace_member'`,
      )
    ).map((c) => c.column_name);
    expect(cols).toContain('large_holding_alert');
    expect(cols).not.toContain('role');
    expect(
      (
        await q<{ column_name: string }>(
          `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='alert'`,
        )
      ).map((c) => c.column_name),
    ).not.toContain('role_at_detection');
    expect(await q(FLAGS)).toEqual([
      { id: expect.anything(), large_holding_alert: true },
      { id: expect.anything(), large_holding_alert: true },
    ]);
    // 이력에는 0004 행이 남아 있다 (0013·0012·0011·0010·0009·0008·0007·0006·0005 행만 지워짐)
    const rows = await migrationRows();
    expect(rows).toHaveLength(5);
    expect(rows.map((r) => Number(r.created_at))).toContain(await journalWhen('0004_watchlist'));

    // 문서가 안내한 수동 조치(하나만 남기고 끄기) 후에는 같은 블록이 성공한다
    await q(`UPDATE workspace_member SET large_holding_alert = false WHERE corp_code = $1`, [
      code(2),
    ]);
    await runBlock(sql4);
    expect(await migrationRows()).toHaveLength(4);
  });
});

describe('H10: 순서 강제 — 0008 이 남은 채 0007 블록을 먼저 실행하면 실패하고 아무것도 바뀌지 않는다', () => {
  it('report_chunk 의 FK 때문에 DROP TABLE report 가 실패하고 트랜잭션이 롤백된다. 0008 블록을 먼저 실행하면 같은 0007 블록이 성공한다', async () => {
    const sql7 = extractBlock(doc, '<!-- test:rollback-0007 -->');
    const sql8 = extractBlock(doc, '<!-- test:rollback-0008 -->');
    const sql9 = extractBlock(doc, '<!-- test:rollback-0009 -->');
    const sql10 = extractBlock(doc, '<!-- test:rollback-0010 -->');
    const sql11 = extractBlock(doc, '<!-- test:rollback-0011 -->');
    const sql12 = extractBlock(doc, '<!-- test:rollback-0012 -->');
    const sql13 = extractBlock(doc, '<!-- test:rollback-0013 -->');
    await recreateDbAtHead();
    await q(`INSERT INTO corp (corp_code, corp_name) VALUES ($1, '회사1')`, [code(1)]);
    await q(
      `INSERT INTO filing (rcept_no, corp_code, corp_name, report_nm, base_report_nm, category, classifier_version, rcept_dt, first_seen_at, raw, origin, is_backfill)
       VALUES ($1, $2, '회사1', '사업보고서 (2025.12)', '사업보고서', 'periodic_report', 1, '2026-03-10', $3, '{}'::jsonb, 'list', true)`,
      [V_REPORT, code(1), T3],
    );
    await q(`INSERT INTO filing_document (rcept_no, status) VALUES ($1, 'fetched')`, [V_REPORT]);
    await q(
      `INSERT INTO report (rcept_no, corp_code, fiscal_period, is_current, index_status, discovered_at, updated_at,
                           chunk_count, chunker_version, embed_model, indexed_at)
       VALUES ($1, $2, '2025.12', true, 'ready', $3, $3, 1, 1, 'bge-m3', $3)`,
      [V_REPORT, code(1), T3],
    );
    await q(
      `INSERT INTO report_chunk (report_id, chunk_no, file_name, start_seq, end_seq, body)
       VALUES ((SELECT id FROM report LIMIT 1), 0, 'a.xml', 0, 0, '본문')`,
    );
    const historyBefore = await migrationRows();
    expect(historyBefore).toHaveLength(14);

    // 잘못된 순서: report 를 참조하는 report_chunk 가 남아 있어 실패 (2BP01 dependent_objects_still_exist)
    await expect(runBlock(sql7)).rejects.toMatchObject({ code: '2BP01' });
    expect(await exists('report')).toBe(true);
    expect(await exists('report_chunk')).toBe(true);
    expect(await count('report_chunk')).toBe(1);
    expect(await migrationRows()).toEqual(historyBefore); // 이력도 그대로
    expect(await hasExtension('vector')).toBe(true);

    // 올바른 순서: 0013 → 0012 → 0011 → 0010 → 0009 → 0008 → 0007
    await runBlock(sql13);
    await runBlock(sql12);
    await runBlock(sql11);
    await runBlock(sql10);
    await runBlock(sql9);
    await runBlock(sql8);
    await runBlock(sql7);
    expect(await exists('report')).toBe(false);
    expect(await exists('report_chunk')).toBe(false);
    expect(await exists('qa_question')).toBe(false);
    expect(await migrationRows()).toEqual(historyBefore.slice(0, 7));
    expect(await hasExtension('vector')).toBe(false);
  });
});

describe('H10: 순서 강제 — 0009 가 남은 채 0008·0007 블록을 먼저 실행하면 qa_question FK 때문에 0007 이 실패한다 (P2-M3)', () => {
  it('질문 행이 있는 상태에서 0008 블록은 성공하지만 0007 블록은 DROP TABLE report 에서 2BP01 로 실패하고 롤백된다. 0009 블록을 먼저 실행하면 성공한다', async () => {
    const sql7 = extractBlock(doc, '<!-- test:rollback-0007 -->');
    const sql8 = extractBlock(doc, '<!-- test:rollback-0008 -->');
    const sql9 = extractBlock(doc, '<!-- test:rollback-0009 -->');
    const sql10 = extractBlock(doc, '<!-- test:rollback-0010 -->');
    const sql11 = extractBlock(doc, '<!-- test:rollback-0011 -->');
    const sql12 = extractBlock(doc, '<!-- test:rollback-0012 -->');
    const sql13 = extractBlock(doc, '<!-- test:rollback-0013 -->');
    await recreateDbAtHead();
    await q(`INSERT INTO corp (corp_code, corp_name) VALUES ($1, '회사1')`, [code(1)]);
    await q(
      `INSERT INTO filing (rcept_no, corp_code, corp_name, report_nm, base_report_nm, category, classifier_version, rcept_dt, first_seen_at, raw, origin, is_backfill)
       VALUES ($1, $2, '회사1', '사업보고서 (2025.12)', '사업보고서', 'periodic_report', 1, '2026-03-10', $3, '{}'::jsonb, 'list', true)`,
      [V_REPORT, code(1), T3],
    );
    await q(`INSERT INTO filing_document (rcept_no, status) VALUES ($1, 'fetched')`, [V_REPORT]);
    await q(
      `INSERT INTO report (rcept_no, corp_code, fiscal_period, is_current, index_status, discovered_at, updated_at)
       VALUES ($1, $2, '2025.12', true, 'queued', $3, $3)`,
      [V_REPORT, code(1), T3],
    );
    await q(
      `INSERT INTO qa_question (report_id, question, status, created_at)
       VALUES ((SELECT id FROM report LIMIT 1), '대기 질문', 'queued', $1)`,
      [T3],
    );
    const historyBefore = await migrationRows();
    expect(historyBefore).toHaveLength(14);

    await runBlock(sql13); // 0013 이 가장 먼저 (성공)
    await runBlock(sql12); // 이어서 0012 (성공)
    await runBlock(sql11); // 이어서 0011 (성공)
    await runBlock(sql10); // 이어서 0010 (성공)
    const afterBad10 = await migrationRows();
    expect(afterBad10).toEqual(historyBefore.slice(0, 10));

    await runBlock(sql8); // 0008 은 qa 와 무관하게 성공한다
    const when8 = await journalWhen('0008_p2_chunks');
    const afterBad8 = await migrationRows();
    expect(afterBad8).toEqual(afterBad10.filter((r) => Number(r.created_at) !== when8));
    expect(afterBad8).toHaveLength(9);

    // 0009 가 남은 채 0007 시도: qa_question → report FK 때문에 실패하고 아무것도 바뀌지 않는다
    await expect(runBlock(sql7)).rejects.toMatchObject({ code: '2BP01' });
    expect(await exists('report')).toBe(true);
    expect(await exists('qa_question')).toBe(true);
    expect(await count('qa_question')).toBe(1);
    expect(await migrationRows()).toEqual(afterBad8);
    expect(await hasExtension('vector')).toBe(true);

    // 올바른 순서: (0013, 0012, 0011, 0010 은 이미 실행됨) → 0009 → (0008 은 이미 실행됨) → 0007
    await runBlock(sql9);
    expect(await exists('qa_question')).toBe(false);
    await runBlock(sql7);
    expect(await exists('report')).toBe(false);
    expect(await migrationRows()).toEqual(historyBefore.slice(0, 7));
  });
});
