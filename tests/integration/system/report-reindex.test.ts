// P2-M2 P2-19: POST /api/admin/reports/{reportId}/reindex
// - 오류 확인 순서: 401 → 403 → 429 → 400 → 404 → 409(already_indexing) → 409(not_retryable)
// - 202 {jobId}: failed → queued, error_code NULL, report.index 1건(dedupe 키), 감사 'report.reindex' 1행 (같은 트랜잭션)
// - 거부(400·404·409)는 아무것도 쓰지 않는다 (감사 행·작업·보고서 모두 그대로)
// - 청크·임베딩은 남겨 둔다. 웹은 임베딩·OpenDART 를 호출하지 않는다 (외부 fetch 0회)
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as reindex } from '@/app/api/admin/reports/[reportId]/reindex/route';
import { POST as login } from '@/app/api/auth/login/route';
import { enqueueJob, reportIndexDedupeKey } from '@/core/jobs/queues';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import { adminAuditLog, jobs, rateLimitBucket } from '@/db/schema/ops';
import { report, reportChunk } from '@/db/schema/reports';
import { reportIdParamSchema } from '@/server/reports';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { chunksOf, indexJobs, reportById, seedIndexableReport } from '../../support/report-index';
import { REPORT_START } from '../../support/reports';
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

const MSG_INVALID = '보고서 ID 는 1 이상의 정수여야 합니다.';
const MSG_NOT_FOUND = '사업보고서를 찾을 수 없습니다.';
const MSG_ALREADY = '이 사업보고서는 이미 색인 대기 중이거나 색인 중입니다.';
const MSG_NOT_RETRYABLE =
  '색인에 실패한 현재 사업보고서만 다시 색인할 수 있습니다 (원문 수집 완료 필요).';

async function install(limit?: number) {
  web = await installWebDeps({
    db,
    clock,
    ...(limit !== undefined ? { adminMutationRateLimitPerMin: limit } : {}),
  });
}

beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set(REPORT_START);
  await truncateAll(db);
  await install();
  cookie = await loginAsAdmin(login);
});
afterEach(() => {
  uninstallWebDeps();
  clearRegisteredSecrets();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
afterAll(async () => close());

const call = (id: string | number, o: RequestOptions = {}) =>
  reindex(makeRequest('POST', `/api/admin/reports/${id}/reindex`, { cookie, ...o }), {
    params: Promise.resolve({ reportId: String(id) }),
  });
const audits = () => db.select().from(adminAuditLog).orderBy(adminAuditLog.id);
const bucketCount = async () => (await db.select().from(rateLimitBucket))[0]?.count ?? 0;
async function errorOf(res: Response) {
  const body = (await res.json()) as { error: { code: string; message: string } };
  expect(Object.keys(body)).toEqual(['error']);
  return body.error;
}
let seq = 0;
/** 가벼운 보고서 시드 (문단 없음) */
function addReport(o: Parameters<typeof seedIndexableReport>[2] = {}) {
  seq += 1;
  return seedIndexableReport(db, clock, {
    rceptNo: `2026032${String(seq).padStart(7, '0')}`,
    fiscalPeriod: `${1900 + seq}.12`,
    files: {},
    indexStatus: 'failed',
    errorCode: 'embedding_unavailable',
    ...o,
  });
}
/** 거부 후에도 보고서·작업·감사가 그대로임을 확인하기 위한 스냅샷 */
async function snapshot() {
  return {
    reports: await db.select().from(report).orderBy(report.id),
    jobs: await db.select().from(jobs).orderBy(jobs.id),
    audits: await audits(),
  };
}

describe('202: failed 현재 보고서를 queued 로 되돌리고 report.index 를 등록한다', () => {
  it('응답 {jobId}, no-store, 보고서 queued·error_code NULL·updated_at, 작업 1건(dedupe 키, 우선순위 0), 감사 1행, 로그', async () => {
    const r = await addReport();
    const res = await call(r.reportId);
    expect(res.status).toBe(202);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as { jobId: number };
    expect(Object.keys(body)).toEqual(['jobId']);

    expect(await reportById(db, r.reportId)).toMatchObject({
      indexStatus: 'queued',
      errorCode: null,
      updatedAt: clock.now(),
    });
    const js = await indexJobs(db);
    expect(js).toHaveLength(1);
    expect(js[0]).toMatchObject({
      id: body.jobId,
      status: 'queued',
      payload: { reportId: r.reportId },
      dedupeKey: reportIndexDedupeKey(r.reportId),
      priority: 0,
      maxAttempts: 3,
    });
    const log = await audits();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      actor: 'admin',
      action: 'report.reindex',
      target: r.rceptNo,
      detail: { reportId: r.reportId, from: 'embedding_unavailable', jobId: body.jobId },
    });
    expect(log[0]!.occurredAt.toISOString()).toBe(clock.now().toISOString());
    expect(
      web.captured.records.some(
        (x) =>
          x.msg === 'report.reindex_enqueued' &&
          x.reportId === r.reportId &&
          x.jobId === body.jobId,
      ),
    ).toBe(true);
  });

  it('감사 detail.from 은 실패 코드 그대로다 (index_interrupted·no_text 등)', async () => {
    const a = await addReport({ errorCode: 'index_interrupted' });
    const b = await addReport({ errorCode: 'no_text' });
    expect((await call(a.reportId)).status).toBe(202);
    expect((await call(b.reportId)).status).toBe(202);
    expect((await audits()).map((x) => (x.detail as { from: string }).from)).toEqual([
      'index_interrupted',
      'no_text',
    ]);
  });

  it('이미 만든 청크·임베딩과 chunk_count 메타데이터는 그대로 남긴다 (이어서 처리)', async () => {
    const r = await addReport();
    await db.execute(
      sql`UPDATE report SET chunk_count = 2, chunker_version = 1 WHERE id = ${r.reportId}`,
    );
    for (let n = 0; n < 2; n++) {
      await db.insert(reportChunk).values({
        reportId: r.reportId,
        chunkNo: n,
        fileName: 'a.xml',
        startSeq: n,
        endSeq: n,
        headingPath: [],
        tableContext: null,
        body: `본문 ${n}`,
      });
    }
    const before = await chunksOf(db, r.reportId);
    expect((await call(r.reportId)).status).toBe(202);
    expect(await chunksOf(db, r.reportId)).toEqual(before);
    expect(await reportById(db, r.reportId)).toMatchObject({ chunkCount: 2, chunkerVersion: 1 });
  });

  it('요청 본문은 무시된다 (이상한 JSON 이어도 202)', async () => {
    const r = await addReport();
    const res = await call(r.reportId, { body: '{"reportId":999,"x":' });
    expect(res.status).toBe(202);
    expect((await indexJobs(db))[0]!.payload).toEqual({ reportId: r.reportId });
  });

  it('임베딩 서버·OpenDART 를 호출하지 않는다 (외부 fetch 0회)', async () => {
    const f = vi.fn(() => {
      throw new Error('외부 호출 금지');
    });
    vi.stubGlobal('fetch', f);
    const r = await addReport();
    expect((await call(r.reportId)).status).toBe(202);
    expect(f).not.toHaveBeenCalled();
  });

  it('종료된(succeeded·dead) 이전 report.index 작업이 있어도 새로 등록된다', async () => {
    const r = await addReport();
    const old = await enqueueJob(
      db,
      'report.index',
      { reportId: r.reportId },
      { now: clock.now() },
    );
    await db.execute(
      sql`UPDATE jobs SET status = 'dead', finished_at = now() WHERE id = ${old.id}`,
    );
    const res = await call(r.reportId);
    expect(res.status).toBe(202);
    const body = (await res.json()) as { jobId: number };
    expect(body.jobId).not.toBe(old.id);
    expect((await indexJobs(db)).map((j) => j.status)).toEqual(['dead', 'queued']);
  });

  it('재색인 후 같은 보고서를 또 요청하면 409 already_indexing (작업 1건, 감사 1행 유지)', async () => {
    const r = await addReport();
    expect((await call(r.reportId)).status).toBe(202);
    const res = await call(r.reportId);
    expect(res.status).toBe(409);
    expect((await errorOf(res)).code).toBe('already_indexing');
    expect(await indexJobs(db)).toHaveLength(1);
    expect(await audits()).toHaveLength(1);
  });

  it('동시 호출 3건: 정확히 하나만 202, 나머지 409 (작업 1건, 감사 1행)', async () => {
    const r = await addReport();
    const results = await Promise.all([call(r.reportId), call(r.reportId), call(r.reportId)]);
    expect(results.map((x) => x.status).sort()).toEqual([202, 409, 409]);
    expect(await indexJobs(db)).toHaveLength(1);
    expect(await audits()).toHaveLength(1);
    expect((await reportById(db, r.reportId)).indexStatus).toBe('queued');
  });

  it('다른 보고서를 건드리지 않는다', async () => {
    const a = await addReport();
    const b = await addReport();
    expect((await call(a.reportId)).status).toBe(202);
    expect(await reportById(db, b.reportId)).toMatchObject({
      indexStatus: 'failed',
      errorCode: 'embedding_unavailable',
    });
  });
});

describe('409 already_indexing: 색인 대기·진행 중이거나 활성 작업이 있다', () => {
  it.each(['queued', 'indexing'] as const)('보고서 상태 %s', async (indexStatus) => {
    const r = await addReport({ indexStatus, errorCode: null });
    const before = await snapshot();
    const res = await call(r.reportId);
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toEqual({ code: 'already_indexing', message: MSG_ALREADY });
    expect(await snapshot()).toEqual(before);
  });

  it.each(['queued', 'running'] as const)(
    'failed 인데 활성 작업(%s)이 남아 있으면 등록하지 않는다',
    async (status) => {
      const r = await addReport();
      const j = await enqueueJob(
        db,
        'report.index',
        { reportId: r.reportId },
        { now: clock.now() },
      );
      if (status === 'running') {
        await db.execute(
          sql`UPDATE jobs SET status = 'running', locked_by = 'w', locked_until = now() + interval '5 minutes' WHERE id = ${j.id}`,
        );
      }
      const before = await snapshot();
      const res = await call(r.reportId);
      expect(res.status).toBe(409);
      expect((await errorOf(res)).code).toBe('already_indexing');
      expect(await snapshot()).toEqual(before);
      expect((await reportById(db, r.reportId)).indexStatus).toBe('failed');
    },
  );
});

describe('409 not_retryable: 색인에 실패한 현재 보고서만 대상이다', () => {
  async function expectRejected(id: number) {
    const before = await snapshot();
    const res = await call(id);
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toEqual({ code: 'not_retryable', message: MSG_NOT_RETRYABLE });
    expect(await snapshot()).toEqual(before);
  }

  it('ready 보고서', async () => {
    const r = await addReport({ indexStatus: 'queued', errorCode: null });
    await db.execute(sql`
      UPDATE report SET index_status = 'ready', chunk_count = 1, chunker_version = 1,
                        embed_model = 'bge-m3', indexed_at = now() WHERE id = ${r.reportId}`);
    await expectRejected(r.reportId);
  });

  it('waiting_source 보고서 (원문 대기)', async () => {
    const r = await addReport({
      indexStatus: 'waiting_source',
      errorCode: null,
      docStatus: 'pending',
    });
    await expectRejected(r.reportId);
  });

  it('대체된(is_current=false) failed 보고서', async () => {
    const r = await addReport({ isCurrent: false });
    await expectRejected(r.reportId);
  });

  it.each(['pending', 'not_found', 'extract_failed'] as const)(
    '원문이 fetched 가 아닌 failed 보고서 (%s)',
    async (docStatus) => {
      const r = await addReport({ docStatus });
      await expectRejected(r.reportId);
    },
  );

  it('거부 시 아무것도 쓰지 않는다 (토큰 버킷은 소비)', async () => {
    const r = await addReport({
      indexStatus: 'waiting_source',
      errorCode: null,
      docStatus: 'pending',
    });
    expect(await bucketCount()).toBe(0);
    await call(r.reportId);
    expect(await bucketCount()).toBe(1);
    expect(await audits()).toHaveLength(0);
    expect(await indexJobs(db)).toHaveLength(0);
  });
});

describe('400·404: 경로 파라미터', () => {
  it.each([
    ['0'],
    ['-1'],
    ['1.5'],
    ['abc'],
    ['01'],
    ['+1'],
    ['1e3'],
    ['0x10'],
    ['9007199254740992'], // MAX_SAFE_INTEGER + 1
    ['12345678901234567'], // 17자리
    ['1 '],
    [' 1'],
  ])('reportId %j → 400 invalid_input, 아무것도 쓰지 않는다', async (id) => {
    await addReport();
    const before = await snapshot();
    const res = await reindex(makeRequest('POST', '/api/admin/reports/x/reindex', { cookie }), {
      params: Promise.resolve({ reportId: id }),
    });
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toEqual({ code: 'invalid_input', message: MSG_INVALID });
    expect(await snapshot()).toEqual(before);
  });

  it('존재하지 않는 ID → 404 not_found (작업·감사 없음)', async () => {
    await addReport();
    const before = await snapshot();
    const res = await call(999_999);
    expect(res.status).toBe(404);
    expect(await errorOf(res)).toEqual({ code: 'not_found', message: MSG_NOT_FOUND });
    expect(await snapshot()).toEqual(before);
  });

  it('최대 안전 정수 경계(9007199254740991)는 형식을 통과해 404 다 (bigint 오류로 500 이 되지 않는다)', async () => {
    const res = await call('9007199254740991');
    expect(res.status).toBe(404);
  });

  it('삭제된 보고서 ID 는 404 다', async () => {
    const r = await addReport();
    await db.execute(sql`DELETE FROM report WHERE id = ${r.reportId}`);
    expect((await call(r.reportId)).status).toBe(404);
  });
});

describe('reportIdParamSchema', () => {
  it.each([
    ['1', 1],
    ['42', 42],
    ['9007199254740991', 9007199254740991],
  ])('%s → %d', (v, n) => {
    expect(reportIdParamSchema.parse(v)).toBe(n);
  });
  it.each(['', '0', '00', '-5', '1.0', 'a', '9007199254740993', '1234567890123456789'])(
    '%j 는 거부한다',
    (v) => {
      expect(reportIdParamSchema.safeParse(v).success).toBe(false);
    },
  );
});

describe('인증·출처·한도 순서 (401 → 403 → 429)', () => {
  it('세션 없음·무효 쿠키 → 401, 상태 변화·버킷 소비 없음', async () => {
    const r = await addReport();
    const before = await snapshot();
    expect((await call(r.reportId, { cookie: undefined })).status).toBe(401);
    expect((await call(r.reportId, { cookie: 'dart_session=invalid' })).status).toBe(401);
    expect(await snapshot()).toEqual(before);
    expect(await bucketCount()).toBe(0);
  });

  it('로그아웃한 세션 → 401', async () => {
    const { POST: logout } = await import('@/app/api/auth/logout/route');
    const r = await addReport();
    await logout(makeRequest('POST', '/api/auth/logout', { cookie }));
    expect((await call(r.reportId)).status).toBe(401);
    expect((await reportById(db, r.reportId)).indexStatus).toBe('failed');
  });

  it('CSRF 헤더(X-Requested-With: fetch) 누락·교차 출처 → 403, 상태 변화·버킷 소비 없음', async () => {
    const r = await addReport();
    const before = await snapshot();
    expect((await call(r.reportId, { csrfHeader: false })).status).toBe(403);
    expect((await call(r.reportId, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await call(r.reportId, { secFetchSite: 'cross-site' })).status).toBe(403);
    expect(await snapshot()).toEqual(before);
    expect(await bucketCount()).toBe(0);
  });

  it('401 이 400·404 보다 먼저다 (세션 없이 잘못된 ID 도 401)', async () => {
    const res = await reindex(makeRequest('POST', '/api/admin/reports/abc/reindex'), {
      params: Promise.resolve({ reportId: 'abc' }),
    });
    expect(res.status).toBe(401);
  });

  it('한도 초과 → 429 rate_limited, 부작용 없음. 429 가 400·404·409 보다 먼저다', async () => {
    uninstallWebDeps();
    await install(2);
    cookie = await loginAsAdmin(login);
    const r = await addReport();
    expect((await call(999_999)).status).toBe(404); // 소비 1
    expect((await call('abc')).status).toBe(400); // 소비 2 (거부된 요청도 센다)
    const before = await snapshot();
    const res = await call(r.reportId);
    expect(res.status).toBe(429);
    expect((await errorOf(res)).code).toBe('rate_limited');
    expect(res.headers.get('retry-after')).toBe('60');
    expect((await call('abc')).status).toBe(429);
    expect((await call(999_999)).status).toBe(429);
    expect(await snapshot()).toEqual(before);
    expect((await reportById(db, r.reportId)).indexStatus).toBe('failed');
  });

  it('성공 요청 1건은 버킷을 1 소비한다', async () => {
    const r = await addReport();
    await call(r.reportId);
    expect(await bucketCount()).toBe(1);
  });
});

describe('보안: 응답·감사·로그에 비밀이 없다', () => {
  it('성공·거부 응답 본문에 rcept_no·오류 코드·내부 정보가 없다', async () => {
    const r = await addReport({ errorCode: 'embedding_model_missing' });
    const ok = await (await call(r.reportId)).text();
    const dup = await (await call(r.reportId)).text();
    for (const text of [ok, dup]) {
      expect(text).not.toContain(r.rceptNo);
      expect(text).not.toContain('embedding_model_missing');
      expect(text).not.toMatch(/localhost|11434|SQL|stack/i);
    }
    expect(JSON.stringify(await audits())).not.toMatch(/localhost|11434|password/i);
    expect(web.captured.text()).not.toMatch(/localhost:11434/);
    // 보고서 행은 eq 로 다시 읽어도 queued 다
    expect((await db.select().from(report).where(eq(report.id, r.reportId)))[0]!.indexStatus).toBe(
      'queued',
    );
  });
});
