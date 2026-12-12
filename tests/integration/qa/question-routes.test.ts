// P2-M3 M3-2, M3-3, M3-10, M3-13: POST /api/admin/qa/questions, DELETE /api/admin/qa/questions/{questionId}
// - POST 오류 확인 순서: 401 → 403 → 429 → 400 → 404 → 409(report_not_ready) → 409(llm_disabled) → 409(already_pending) → 202
// - 202 {questionId}: 질문(queued, 정규화한 질문), qa.answer 작업(우선순위 20, dedupe 키), 감사 'qa.ask' 가 한 트랜잭션. 거부는 아무것도 쓰지 않는다
// - 동시 요청: 대기 중 질문은 전체 1건 (부분 유니크 인덱스 + 23505 매핑)
// - DELETE 순서: 401 → 403 → 429 → 400 → 404 → 409(question_pending: generating) → 204, llm_call 원장은 남는다
// - 웹은 임베딩·LLM·OpenDART 를 호출하지 않는다 (외부 fetch 0회), 질문 원문은 감사 기록·로그에 없다
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DELETE as deleteQuestion } from '@/app/api/admin/qa/questions/[questionId]/route';
import { POST as createQuestion } from '@/app/api/admin/qa/questions/route';
import { POST as login } from '@/app/api/auth/login/route';
import { qaAnswerDedupeKey } from '@/core/jobs/queues';
import { upsertActiveProvider } from '@/core/llm-settings/repository';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import { adminAuditLog, jobs, rateLimitBucket } from '@/db/schema/ops';
import { report } from '@/db/schema/reports';
import { citation, llmCall } from '@/db/schema/summaries';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { genResult, generateSpy } from '../../support/summary-fixtures';
import {
  REPORT_START,
  answersOf,
  countRows,
  createQaHarness,
  qaCallsOf,
  qaCitationsOf,
  qaJson,
  questionOf,
  questionsOf,
  seedQaReport,
  validQaOutput,
  Q_REVENUE,
  type SeededQaReport,
} from '../../support/qa';
import {
  installWebDeps,
  loginAsAdmin,
  makeRequest,
  uninstallWebDeps,
  type RequestOptions,
  type WebTestContext,
} from '../../support/web';

const { db, close } = createTestDb({ max: 20 });
const clock = createFakeClock(REPORT_START);
let web: WebTestContext;
let cookie: string;
let seeded: SeededQaReport;

const MSG_QUESTION = '질문은 공백을 제외하고 1~500자여야 합니다.';
const MSG_NOT_FOUND = '사업보고서를 찾을 수 없습니다.';
const MSG_NOT_READY = '질의 가능한(색인 완료) 현재 사업보고서가 아닙니다.';
const MSG_DISABLED = 'LLM 제공자가 꺼져 있어 질문할 수 없습니다. 설정에서 제공자를 선택하세요.';
const MSG_PENDING = '답변을 생성 중인 질문이 있습니다. 완료된 뒤 다시 질문하세요.';
const MSG_Q_NOT_FOUND = '질문을 찾을 수 없습니다.';
const MSG_Q_PENDING = '답변을 생성 중인 질문은 삭제할 수 없습니다. 완료된 뒤 삭제하세요.';
const MSG_Q_ID = '질문 ID 는 1 이상의 정수여야 합니다.';

async function install(o: { limit?: number; provider?: string } = {}) {
  web = await installWebDeps({
    db,
    clock,
    llmProvider: o.provider ?? 'mock',
    ...(o.limit !== undefined ? { adminMutationRateLimitPerMin: o.limit } : {}),
  });
}

beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set(REPORT_START);
  await truncateAll(db);
  await install();
  cookie = await loginAsAdmin(login);
  seeded = await seedQaReport(db, clock);
});
afterEach(() => {
  uninstallWebDeps();
  clearRegisteredSecrets();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
afterAll(async () => close());

const post = (json: unknown, o: RequestOptions = {}) =>
  createQuestion(makeRequest('POST', '/api/admin/qa/questions', { cookie, json, ...o }));
const ask = (question: string, reportId = seeded.reportId, o: RequestOptions = {}) =>
  post({ reportId, question }, o);
const del = (id: string | number, o: RequestOptions = {}) =>
  deleteQuestion(makeRequest('DELETE', `/api/admin/qa/questions/${id}`, { cookie, ...o }), {
    params: Promise.resolve({ questionId: String(id) }),
  });
const audits = () => db.select().from(adminAuditLog).orderBy(adminAuditLog.id);
const qaJobs = () => db.select().from(jobs).where(eq(jobs.queue, 'qa.answer')).orderBy(jobs.id);
const bucketCount = async () => (await db.select().from(rateLimitBucket))[0]?.count ?? 0;
async function errorOf(res: Response) {
  const body = (await res.json()) as { error: { code: string; message: string } };
  expect(Object.keys(body)).toEqual(['error']);
  return body.error;
}
/** 거부 후에도 질문·작업·감사·호출 원장이 그대로임을 확인하기 위한 스냅샷 */
async function snapshot() {
  return {
    questions: await questionsOf(db),
    jobs: await db.select().from(jobs).orderBy(jobs.id),
    audits: await audits(),
    calls: await db.select().from(llmCall).orderBy(llmCall.id),
  };
}
const setStatus = (id: number, status: 'generating' | 'queued') =>
  db.execute(
    sql`UPDATE qa_question SET status = ${status}, completed_at = NULL, started_at = ${status === 'generating' ? clock.now() : null} WHERE id = ${id}`,
  );

describe('POST 202: 질문 등록', () => {
  it('응답 {questionId}, no-store, 질문(queued·정규화), 작업 1건(우선순위 20·dedupe 키·payload), 감사 1행, 로그', async () => {
    const res = await ask('  반도체   부문의\t매출액은\n얼마인가요?  ');
    expect(res.status).toBe(202);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as { questionId: number };
    expect(Object.keys(body)).toEqual(['questionId']);

    const qs = await questionsOf(db);
    expect(qs).toHaveLength(1);
    expect(qs[0]).toMatchObject({
      id: body.questionId,
      reportId: seeded.reportId,
      question: '반도체 부문의 매출액은 얼마인가요?',
      status: 'queued',
      errorClass: null,
      llmCallId: null,
      completedAt: null,
      startedAt: null,
      droppedStatements: 0,
      droppedCitations: 0,
    });
    expect(qs[0]!.createdAt).toEqual(clock.now());

    const js = await qaJobs();
    expect(js).toHaveLength(1);
    expect(js[0]).toMatchObject({
      status: 'queued',
      payload: { questionId: body.questionId },
      dedupeKey: qaAnswerDedupeKey(body.questionId),
      priority: 20,
      maxAttempts: 1,
    });

    const log = await audits();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      actor: 'admin',
      action: 'qa.ask',
      target: seeded.rceptNo,
      detail: { questionId: body.questionId, reportId: seeded.reportId, jobId: js[0]!.id },
    });
    expect(log[0]!.occurredAt.toISOString()).toBe(clock.now().toISOString());
    expect(
      web.captured.records.some(
        (x) =>
          x.msg === 'qa.question_enqueued' &&
          x.questionId === body.questionId &&
          x.reportId === seeded.reportId &&
          x.jobId === js[0]!.id,
      ),
    ).toBe(true);
  });

  it('웹은 임베딩·LLM·OpenDART 를 호출하지 않는다 (전역 fetch 0회), 질문 행은 LLM 호출 원장을 만들지 않는다', async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('외부 호출 금지')));
    vi.stubGlobal('fetch', fetchSpy);
    expect((await ask('매출액은?')).status).toBe(202);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await db.select().from(llmCall)).toHaveLength(0);
  });

  it('질문 원문은 감사 기록과 로그에 남지 않는다 (ID·rcept_no 만)', async () => {
    const sentinel = 'SENTINELROUTEQ4471';
    expect((await ask(`${sentinel} 매출액은?`)).status).toBe(202);
    expect(JSON.stringify(await audits())).not.toContain(sentinel);
    expect(web.captured.text()).not.toContain(sentinel);
    expect(JSON.stringify(await db.select().from(jobs))).not.toContain(sentinel);
  });

  it('성공 요청 1건은 admin.mutation 버킷을 1 소비한다', async () => {
    await ask('매출액은?');
    expect(await bucketCount()).toBe(1);
  });

  it('질문 글자 수 경계: 정규화 후 1자·500자는 허용된다 (500자 = DB CHECK 상한)', async () => {
    expect((await ask('가')).status).toBe(202);
    await db.execute(sql`UPDATE qa_question SET status = 'failed', completed_at = now()`);
    expect((await ask('나'.repeat(500))).status).toBe(202);
    expect((await questionsOf(db)).map((q) => q.question.length)).toEqual([1, 500]);
  });

  it('공백이 많은 원문은 정규화한 길이로 판정한다: 원문 5,000자(공백 포함)도 정규화 뒤 3자면 허용', async () => {
    const raw = `가${' '.repeat(4998)}나`;
    expect(raw.length).toBe(5000);
    const res = await ask(raw);
    expect(res.status).toBe(202);
    expect((await questionsOf(db))[0]!.question).toBe('가 나');
  });
});

describe('POST 400: 본문·질문 검증 (아무것도 쓰지 않는다)', () => {
  it.each([
    ['빈 질문', ''],
    ['공백만', ' \t\n　  '],
    ['제어 문자만', '\u0000\u0001\u0007'],
    ['정규화 뒤 501자', '가'.repeat(501)],
  ])('%s → 400 invalid_input (질문 안내 문구)', async (_n, question) => {
    const before = await snapshot();
    const res = await ask(question);
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toEqual({ code: 'invalid_input', message: MSG_QUESTION });
    expect(await snapshot()).toEqual(before);
  });

  it('원문이 5,001자면 본문 검증에서 400 (정규화 전 상한)', async () => {
    const before = await snapshot();
    const res = await ask(`가${' '.repeat(4999)}나`);
    expect(res.status).toBe(400);
    expect((await errorOf(res)).code).toBe('invalid_input');
    expect(await snapshot()).toEqual(before);
  });

  it.each([
    ['reportId 누락', { question: '질문' }],
    ['question 누락', { reportId: 1 }],
    ['reportId 가 문자열', { reportId: '1', question: '질문' }],
    ['reportId 0', { reportId: 0, question: '질문' }],
    ['reportId 음수', { reportId: -1, question: '질문' }],
    ['reportId 소수', { reportId: 1.5, question: '질문' }],
    [
      'reportId 가 안전하지 않은 큰 수',
      { reportId: Number.MAX_SAFE_INTEGER + 10, question: '질문' },
    ],
    ['question 이 숫자', { reportId: 1, question: 123 }],
    ['question 이 null', { reportId: 1, question: null }],
    ['알 수 없는 키(strict)', { reportId: 1, question: '질문', extra: 1 }],
    ['배열 본문', [1, 2]],
    ['null 본문', null],
  ])('본문 형식 오류(%s) → 400 invalid_input', async (_n, json) => {
    const before = await snapshot();
    const res = await post(json);
    expect(res.status).toBe(400);
    expect((await errorOf(res)).code).toBe('invalid_input');
    expect(await snapshot()).toEqual(before);
  });

  it('JSON 이 아닌 본문·Content-Type 불일치·본문 없음 → 400', async () => {
    const before = await snapshot();
    expect((await post(undefined, { body: '{not json' })).status).toBe(400);
    expect((await post(undefined, { body: '{}', contentType: 'text/plain' })).status).toBe(400);
    expect((await post(undefined, { body: '{}', contentType: null })).status).toBe(400);
    expect((await post(undefined)).status).toBe(400);
    expect(await snapshot()).toEqual(before);
  });

  it('본문이 16 KB 를 넘으면 400', async () => {
    const before = await snapshot();
    const res = await post(undefined, {
      body: JSON.stringify({ reportId: seeded.reportId, question: '가', pad: 'x'.repeat(17_000) }),
    });
    expect(res.status).toBe(400);
    expect(await snapshot()).toEqual(before);
  });

  it('400 이 404·409 보다 먼저다 (잘못된 질문 + 없는 보고서·대기 질문 있음도 400)', async () => {
    expect((await ask('', 999_999)).status).toBe(400);
    expect((await ask('매출액은?')).status).toBe(202);
    expect((await ask('')).status).toBe(400);
  });
});

describe('POST 404 / 409 판정 순서', () => {
  it('없는 보고서 → 404 not_found, 아무것도 쓰지 않는다', async () => {
    const before = await snapshot();
    const res = await ask('매출액은?', 999_999);
    expect(res.status).toBe(404);
    expect(await errorOf(res)).toEqual({ code: 'not_found', message: MSG_NOT_FOUND });
    expect(await snapshot()).toEqual(before);
  });

  it.each([
    [
      '대체됨(is_current=false)',
      () => db.update(report).set({ isCurrent: false, supersededAt: clock.now() }),
    ],
    ['색인 대기(queued)', () => db.update(report).set({ indexStatus: 'queued' })],
    ['색인 중(indexing)', () => db.update(report).set({ indexStatus: 'indexing' })],
    [
      '색인 실패(failed)',
      () => db.update(report).set({ indexStatus: 'failed', errorCode: 'index_interrupted' }),
    ],
    ['원문 대기(waiting_source)', () => db.update(report).set({ indexStatus: 'waiting_source' })],
  ])('보고서가 %s → 409 report_not_ready, 아무것도 쓰지 않는다', async (_n, mutate) => {
    await mutate();
    const before = await snapshot();
    const res = await ask('매출액은?');
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toEqual({ code: 'report_not_ready', message: MSG_NOT_READY });
    expect(await snapshot()).toEqual(before);
  });

  it('실제 제공자가 none 이면(env) 409 llm_disabled, 아무것도 쓰지 않는다', async () => {
    uninstallWebDeps();
    await install({ provider: 'none' });
    cookie = await loginAsAdmin(login);
    const before = await snapshot();
    const res = await ask('매출액은?');
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toEqual({ code: 'llm_disabled', message: MSG_DISABLED });
    expect(await snapshot()).toEqual(before);
  });

  it('DB 설정이 env 보다 우선한다: env 가 mock 이어도 DB 가 none 이면 llm_disabled, DB 가 ollama 면 통과', async () => {
    await upsertActiveProvider(db, 'none', clock.now());
    expect((await errorOf(await ask('매출액은?'))).code).toBe('llm_disabled');
    await upsertActiveProvider(db, 'ollama', clock.now());
    expect((await ask('매출액은?')).status).toBe(202);
  });

  it('대기 중(queued) 질문이 있으면 409 already_pending, 아무것도 쓰지 않는다', async () => {
    expect((await ask('첫 질문')).status).toBe(202);
    const before = await snapshot();
    const res = await ask('둘째 질문');
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toEqual({ code: 'already_pending', message: MSG_PENDING });
    expect(await snapshot()).toEqual(before);
  });

  it('generating 질문이 있어도 409 already_pending 이다 (다른 보고서에 대한 질문도 전체 1건)', async () => {
    const id = ((await (await ask('첫 질문')).json()) as { questionId: number }).questionId;
    await setStatus(id, 'generating');
    const other = await seedQaReport(db, clock, {
      rceptNo: '20260320000001',
      fiscalPeriod: '2024.12',
    });
    const before = await snapshot();
    expect((await errorOf(await ask('둘째 질문', other.reportId))).code).toBe('already_pending');
    expect((await errorOf(await ask('셋째 질문'))).code).toBe('already_pending');
    expect(await snapshot()).toEqual(before);
  });

  it('끝난 질문(ready·failed·no_evidence·cap_exceeded)은 슬롯을 차지하지 않는다', async () => {
    for (const status of ['failed', 'cap_exceeded']) {
      const res = await ask(`질문 ${status}`);
      expect(res.status).toBe(202);
      const id = ((await res.json()) as { questionId: number }).questionId;
      await db.execute(
        sql`UPDATE qa_question SET status = ${status}, completed_at = now() WHERE id = ${id}`,
      );
    }
    expect((await questionsOf(db)).map((q) => q.status)).toEqual(['failed', 'cap_exceeded']);
  });

  it('판정 순서: report_not_ready 가 llm_disabled 보다, llm_disabled 가 already_pending 보다 먼저다', async () => {
    expect((await ask('첫 질문')).status).toBe(202); // 대기 1건
    uninstallWebDeps();
    await install({ provider: 'none' });
    cookie = await loginAsAdmin(login);
    // 제공자 none + 대기 질문 있음 → llm_disabled
    expect((await errorOf(await ask('둘째'))).code).toBe('llm_disabled');
    // 보고서 미준비 + 제공자 none + 대기 질문 있음 → report_not_ready
    await db.update(report).set({ indexStatus: 'queued' });
    expect((await errorOf(await ask('셋째'))).code).toBe('report_not_ready');
  });
});

describe('POST 인증·출처·한도 순서 (401 → 403 → 429)', () => {
  it('세션 없음·무효 쿠키 → 401, 상태 변화·버킷 소비 없음 (잘못된 본문이어도 401)', async () => {
    const before = await snapshot();
    expect((await ask('질문', seeded.reportId, { cookie: undefined })).status).toBe(401);
    expect((await ask('질문', seeded.reportId, { cookie: 'dart_session=invalid' })).status).toBe(
      401,
    );
    expect((await post({ bad: true }, { cookie: undefined })).status).toBe(401);
    expect(await snapshot()).toEqual(before);
    expect(await bucketCount()).toBe(0);
  });

  it('CSRF 헤더(X-Requested-With: fetch) 누락·교차 출처 → 403, 상태 변화·버킷 소비 없음', async () => {
    const before = await snapshot();
    expect((await ask('질문', seeded.reportId, { csrfHeader: false })).status).toBe(403);
    expect((await ask('질문', seeded.reportId, { origin: 'https://evil.example' })).status).toBe(
      403,
    );
    expect((await ask('질문', seeded.reportId, { secFetchSite: 'cross-site' })).status).toBe(403);
    expect(await snapshot()).toEqual(before);
    expect(await bucketCount()).toBe(0);
  });

  it('한도 초과 → 429 rate_limited, 부작용 없음. 429 가 400·404·409 보다 먼저다', async () => {
    uninstallWebDeps();
    await install({ limit: 2 });
    cookie = await loginAsAdmin(login);
    expect((await ask('', seeded.reportId)).status).toBe(400); // 소비 1 (거부된 요청도 센다)
    expect((await ask('질문', 999_999)).status).toBe(404); // 소비 2
    const before = await snapshot();
    const res = await ask('질문');
    expect(res.status).toBe(429);
    expect((await errorOf(res)).code).toBe('rate_limited');
    expect(res.headers.get('retry-after')).toBe('60');
    expect((await ask('')).status).toBe(429);
    expect((await ask('질문', 999_999)).status).toBe(429);
    expect(await snapshot()).toEqual(before);
  });
});

describe('POST 원자성과 동시성 (M3-2, M3-3)', () => {
  /** 임시 트리거 설치·해제 (테스트 DB 의 공용 객체이므로 항상 정리한다) */
  async function withTrigger(
    table: string,
    body: string,
    when: 'BEFORE' | 'AFTER',
    run: () => Promise<void>,
  ) {
    const fn = `zz_test_fn_${table}`;
    await db.execute(
      sql.raw(
        `CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger AS $$ BEGIN ${body} END; $$ LANGUAGE plpgsql`,
      ),
    );
    await db.execute(
      sql.raw(
        `CREATE TRIGGER zz_test_trg ${when} INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION ${fn}()`,
      ),
    );
    try {
      await run();
    } finally {
      await db.execute(sql.raw(`DROP TRIGGER IF EXISTS zz_test_trg ON ${table}`));
      await db.execute(sql.raw(`DROP FUNCTION IF EXISTS ${fn}()`));
    }
  }

  it('작업 등록이 실패하면 질문 행도 감사 기록도 남지 않는다 (한 트랜잭션, 500)', async () => {
    await withTrigger(
      'jobs',
      `IF NEW.queue = 'qa.answer' THEN RAISE EXCEPTION 'forced failure'; END IF; RETURN NEW;`,
      'BEFORE',
      async () => {
        const res = await ask('매출액은?');
        expect(res.status).toBe(500);
        expect((await errorOf(res)).code).toBe('internal_error');
      },
    );
    expect(await countRows(db, 'qa_question')).toBe(0);
    expect(await qaJobs()).toHaveLength(0);
    expect(await audits()).toHaveLength(0);
    // 실패한 시도가 슬롯을 남기지 않는다: 같은 요청이 이제 성공한다
    expect((await ask('매출액은?')).status).toBe(202);
  });

  it('감사 기록이 실패하면 질문 행도 작업도 남지 않는다 (한 트랜잭션, 500)', async () => {
    await withTrigger(
      'admin_audit_log',
      `RAISE EXCEPTION 'forced failure';`,
      'BEFORE',
      async () => {
        expect((await ask('매출액은?')).status).toBe(500);
      },
    );
    expect(await countRows(db, 'qa_question')).toBe(0);
    expect(await qaJobs()).toHaveLength(0);
    expect(await audits()).toHaveLength(0);
  });

  it('동시에 6건을 보내면 정확히 1건만 202 이고 나머지는 409 already_pending: 질문·작업·감사 각 1건', async () => {
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => ask(`동시 질문 ${i}`)));
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([202, 409, 409, 409, 409, 409]);
    for (const r of results.filter((x) => x.status === 409)) {
      expect(await errorOf(r)).toEqual({ code: 'already_pending', message: MSG_PENDING });
    }
    expect(await countRows(db, 'qa_question', `status IN ('queued', 'generating')`)).toBe(1);
    expect(await countRows(db, 'qa_question')).toBe(1);
    expect(await qaJobs()).toHaveLength(1);
    expect(await audits()).toHaveLength(1);
  });

  it('사전 확인을 모두 통과한 동시 요청도 부분 유니크 인덱스(23505)가 막고 진 쪽은 아무것도 남기지 않는다', async () => {
    // INSERT 직전 트리거가 0.4초 쉬므로 두 요청 모두 "대기 질문 없음" 사전 확인을 통과한 뒤 같은 인덱스 항목을 두고 충돌한다
    let results: Response[] = [];
    await withTrigger('qa_question', `PERFORM pg_sleep(0.4); RETURN NEW;`, 'BEFORE', async () => {
      results = await Promise.all([ask('경합 질문 A'), ask('경합 질문 B')]);
    });
    expect(results.map((r) => r.status).sort()).toEqual([202, 409]);
    const loser = results.find((r) => r.status === 409)!;
    expect(await errorOf(loser)).toEqual({ code: 'already_pending', message: MSG_PENDING });
    expect(await countRows(db, 'qa_question')).toBe(1);
    expect(await qaJobs()).toHaveLength(1);
    expect(await audits()).toHaveLength(1);
    // 진 쪽의 오류는 서버 오류(500)로 새지 않았다
    expect(results.every((r) => r.status !== 500)).toBe(true);
  });
});

describe('DELETE: 질문 삭제 (M3-13)', () => {
  /** 파이프라인으로 ready 질문 1건(문장 2·인용 2)을 만든다 */
  async function makeReady() {
    const spy = generateSpy(genResult(validQaOutput()));
    const h = createQaHarness({ db, clock, generate: spy.fn });
    const res = await ask('반도체 부문 매출액은?');
    const id = ((await res.json()) as { questionId: number }).questionId;
    await h.drain();
    expect((await questionOf(db, id))!.status).toBe('ready');
    return { id, h, spy };
  }

  it('ready 질문 삭제 → 204(본문 없음): 질문·문장·인용이 사라지고 llm_call 원장은 남으며 감사 1행(질문 원문 없음)', async () => {
    const { id } = await makeReady();
    const q = (await questionOf(db, id))!;
    expect(await answersOf(db, id)).toHaveLength(2);
    expect(await qaCitationsOf(db)).toHaveLength(2);
    // 요약 인용은 건드리지 않는다
    await db.insert(citation).values({
      ownerType: 'summary_bullet',
      ownerId: 1,
      rceptNo: seeded.rceptNo,
      fileName: 'main.xml',
      paraId: 'p00001',
      charStart: 0,
      charEnd: 5,
      quote: '반도체 부문',
    });
    const auditsBefore = (await audits()).length;

    const res = await del(id);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect(await questionOf(db, id)).toBeUndefined();
    expect(await answersOf(db, id)).toHaveLength(0);
    expect(await qaCitationsOf(db)).toHaveLength(0);
    expect(await countRows(db, 'qa_answer')).toBe(0);
    expect(await countRows(db, 'citation', `owner_type = 'summary_bullet'`)).toBe(1);
    // 원장 보존: 같은 행이 그대로 있다
    const calls = await qaCallsOf(db);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.id).toBe(q.llmCallId);
    expect(calls[0]!.status).toBe('succeeded');

    const log = await audits();
    expect(log).toHaveLength(auditsBefore + 1);
    expect(log.at(-1)).toMatchObject({
      actor: 'admin',
      action: 'qa.question_delete',
      target: seeded.rceptNo,
      detail: { questionId: id, reportId: seeded.reportId, status: 'ready' },
    });
    expect(JSON.stringify(log.at(-1))).not.toContain('반도체 부문 매출액은?');
    expect(
      web.captured.records.some((x) => x.msg === 'qa.question_deleted' && x.questionId === id),
    ).toBe(true);
  });

  it.each(['failed', 'no_evidence', 'validation_failed', 'cap_exceeded'] as const)(
    '%s 질문도 삭제할 수 있다',
    async (status) => {
      const id = ((await (await ask('매출액은?')).json()) as { questionId: number }).questionId;
      const needsCall = status === 'no_evidence' || status === 'validation_failed';
      let callId: number | null = null;
      if (needsCall) {
        const [c] = await db
          .insert(llmCall)
          .values({
            calledAt: clock.now(),
            kstDate: '2026-03-03',
            purpose: 'qa_answer',
            rceptNo: seeded.rceptNo,
            provider: 'mock',
            status: 'succeeded',
          })
          .returning({ id: llmCall.id });
        callId = c!.id;
      }
      await db.execute(
        sql`UPDATE qa_question SET status = ${status}, completed_at = now(), llm_call_id = ${callId} WHERE id = ${id}`,
      );
      expect((await del(id)).status).toBe(204);
      expect(await questionOf(db, id)).toBeUndefined();
      expect((await audits()).at(-1)).toMatchObject({
        action: 'qa.question_delete',
        detail: { questionId: id, status },
      });
      expect(await db.select().from(llmCall)).toHaveLength(needsCall ? 1 : 0);
    },
  );

  it('queued 질문 삭제 → 204, 이미 등록된 작업은 외부 호출 없이 끝난다 (임베딩·생성 0회), 슬롯이 풀려 다시 질문할 수 있다', async () => {
    const id = ((await (await ask('매출액은?')).json()) as { questionId: number }).questionId;
    expect((await ask('둘째')).status).toBe(409);
    expect((await del(id)).status).toBe(204);
    expect(await countRows(db, 'qa_question')).toBe(0);
    expect((await audits()).at(-1)).toMatchObject({
      detail: { questionId: id, status: 'queued' },
    });
    const spy = generateSpy(genResult(validQaOutput()));
    const h = createQaHarness({ db, clock, generate: spy.fn });
    // 작업은 남아 있지만 가져갈 질문이 없다
    expect(await qaJobs()).toHaveLength(1);
    expect(await h.run()).toBe('processed');
    expect(h.embedCalls()).toBe(0);
    expect(spy.calls).toHaveLength(0);
    expect(await qaCallsOf(db)).toHaveLength(0);
    expect((await qaJobs())[0]!.status).toBe('succeeded');
    // 슬롯이 풀렸다
    expect((await ask('다시 질문')).status).toBe(202);
  });

  it('generating 질문 → 409 question_pending, 아무것도 지우지 않고 감사 기록도 없다', async () => {
    const id = ((await (await ask('매출액은?')).json()) as { questionId: number }).questionId;
    await setStatus(id, 'generating');
    const before = await snapshot();
    const res = await del(id);
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toEqual({ code: 'question_pending', message: MSG_Q_PENDING });
    expect(await snapshot()).toEqual(before);
  });

  it('없는 질문 → 404 not_found, 이미 지운 질문을 다시 지워도 404', async () => {
    const before = await snapshot();
    const res = await del(999_999);
    expect(res.status).toBe(404);
    expect(await errorOf(res)).toEqual({ code: 'not_found', message: MSG_Q_NOT_FOUND });
    expect(await snapshot()).toEqual(before);
    const { id } = await makeReady();
    expect((await del(id)).status).toBe(204);
    expect((await del(id)).status).toBe(404);
  });

  it.each(['abc', '0', '-1', '1.5', '01', '1e3', ' 1', '99999999999999999', '9007199254740993'])(
    '질문 ID %j 는 → 400 invalid_input, 아무것도 지우지 않는다',
    async (badId) => {
      const { id } = await makeReady();
      const before = await snapshot();
      const res = await deleteQuestion(
        makeRequest('DELETE', '/api/admin/qa/questions/x', { cookie }),
        { params: Promise.resolve({ questionId: badId }) },
      );
      expect(res.status).toBe(400);
      expect(await errorOf(res)).toEqual({ code: 'invalid_input', message: MSG_Q_ID });
      expect(await snapshot()).toEqual(before);
      expect(await questionOf(db, id)).toBeDefined();
    },
  );

  it('다른 질문의 문장·인용·원장은 건드리지 않는다', async () => {
    const { id: first } = await makeReady();
    const second = ((await (await ask('영업이익률은?')).json()) as { questionId: number })
      .questionId;
    const h = createQaHarness({
      db,
      clock,
      generate: generateSpy(genResult(qaJson([{ text: '다른 답', quotes: [Q_REVENUE] }]))).fn,
    });
    await h.drain();
    expect((await questionOf(db, second))!.status).toBe('ready');
    expect((await del(first)).status).toBe(204);
    expect(await answersOf(db, second)).toHaveLength(1);
    expect(await qaCitationsOf(db)).toHaveLength(1);
    expect(await qaCallsOf(db)).toHaveLength(2);
  });

  it('인증·출처·한도: 401 → 403 → 429, 그리고 429 가 400·404·409 보다 먼저다', async () => {
    const { id } = await makeReady();
    const before = await snapshot();
    expect((await del(id, { cookie: undefined })).status).toBe(401);
    expect((await del('abc', { cookie: undefined })).status).toBe(401);
    expect((await del(id, { csrfHeader: false })).status).toBe(403);
    expect((await del(id, { origin: 'https://evil.example' })).status).toBe(403);
    expect(await snapshot()).toEqual(before);

    // 앞선 요청이 같은 분의 버킷을 이미 소비했으므로 비우고 한도 2 로 다시 시작한다
    await db.delete(rateLimitBucket);
    uninstallWebDeps();
    await install({ limit: 2 });
    cookie = await loginAsAdmin(login);
    expect((await del('abc')).status).toBe(400); // 소비 1
    expect((await del(999_999)).status).toBe(404); // 소비 2
    const res = await del(id);
    expect(res.status).toBe(429);
    expect((await errorOf(res)).code).toBe('rate_limited');
    expect((await del('abc')).status).toBe(429);
    expect(await questionOf(db, id)).toBeDefined();
  });

  it('웹은 삭제 중에도 외부 호출을 하지 않는다 (전역 fetch 0회)', async () => {
    const { id } = await makeReady();
    const fetchSpy = vi.fn(() => Promise.reject(new Error('외부 호출 금지')));
    vi.stubGlobal('fetch', fetchSpy);
    expect((await del(id)).status).toBe(204);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
