// M6-19 (DB 1): 요약 정리의 두 쌍(요약+llm_call, 요약+문서)은 각각 한 트랜잭션이다.
// 짝 테이블 갱신이 실패하면 요약 행도 바뀌지 않고(전부 롤백), 장애 해소 후 다음 정리가 둘 다 마무리한다.
// 장애는 임시 트리거(UPDATE 시 예외)로 주입한다. 트리거는 항상 제거한다.
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SUMMARY_ABANDON_MS, sweepSummaries } from '@/core/summaries/sweep';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import {
  documentOf,
  llmCallsOf,
  seedSummaryAlert,
  summaryOf,
} from '../../support/summary-pipeline';

const { db, close } = createTestDb({ max: 10 });
const START = '2026-03-10T01:00:00.000Z';
const clock = createFakeClock(START);

beforeEach(async () => {
  clock.set(START);
  await truncateAll(db);
});
afterEach(async () => {
  await db.execute(sql`DROP TRIGGER IF EXISTS test_fail_llm_update ON llm_call`);
  await db.execute(sql`DROP TRIGGER IF EXISTS test_fail_doc_update ON filing_document`);
  await db.execute(sql`DROP FUNCTION IF EXISTS test_sweep_fail()`);
});
afterAll(async () => close());

/** drizzle 은 DB 오류를 'Failed query' 로 감싸므로 cause 의 원래 메시지로 판정한다 */
async function expectInjectedFailure(promise: Promise<unknown>) {
  const err = (await promise.then(
    () => undefined,
    (e: unknown) => e,
  )) as { message?: string; cause?: { message?: string } } | undefined;
  expect(err, '정리가 실패해야 합니다').toBeDefined();
  expect(`${err!.message ?? ''} ${err!.cause?.message ?? ''}`).toMatch(/injected sweep failure/);
}

async function installFailTrigger(table: 'llm_call' | 'filing_document', name: string) {
  await db.execute(sql`
    CREATE OR REPLACE FUNCTION test_sweep_fail() RETURNS trigger LANGUAGE plpgsql AS
    $$ BEGIN RAISE EXCEPTION 'injected sweep failure'; END; $$
  `);
  await db.execute(
    sql.raw(
      `CREATE TRIGGER ${name} BEFORE UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION test_sweep_fail()`,
    ),
  );
}
const dropTrigger = (table: string, name: string) =>
  db.execute(sql.raw(`DROP TRIGGER IF EXISTS ${name} ON ${table}`));

/** 작업 없이 남은 generating 요약 + pending llm_call (워커가 죽은 상태) */
async function seedGenerating() {
  const { rceptNo } = await seedSummaryAlert(db, clock);
  await db.execute(sql`
    INSERT INTO llm_call (called_at, kst_date, purpose, rcept_no, provider, model, status)
    VALUES (${clock.now()}, '2026-03-10', 'filing_summary', ${rceptNo}, 'mock', 'mock', 'pending')
  `);
  await db.execute(sql`
    UPDATE filing_summary SET status = 'generating', provider = 'mock', model_requested = 'mock'
    WHERE rcept_no = ${rceptNo}
  `);
  // document.fetch 작업은 이 단계와 무관하다 (summary:* 작업만 활성 판정에 쓰인다)
  return rceptNo;
}

describe('M6-19: 1단계 — generating → failed(lease_expired) 와 llm_call → failed', () => {
  it('정상: 두 행이 같은 정리에서 함께 바뀐다', async () => {
    const rceptNo = await seedGenerating();
    const res = await sweepSummaries(db, clock.now());
    expect(res.leaseExpired).toBe(1);
    expect((await summaryOf(db, rceptNo))!).toMatchObject({
      status: 'failed',
      errorClass: 'lease_expired',
    });
    expect((await llmCallsOf(db, rceptNo))[0]).toMatchObject({
      status: 'failed',
      errorClass: 'lease_expired',
    });
  });

  it('llm_call 갱신이 실패하면 요약 행도 generating 그대로 (한 트랜잭션 롤백)', async () => {
    const rceptNo = await seedGenerating();
    await installFailTrigger('llm_call', 'test_fail_llm_update');
    await expectInjectedFailure(sweepSummaries(db, clock.now()));
    const s = (await summaryOf(db, rceptNo))!;
    expect(s.status).toBe('generating');
    expect(s.errorClass).toBeNull();
    expect(s.completedAt).toBeNull();
    expect((await llmCallsOf(db, rceptNo))[0]).toMatchObject({
      status: 'pending',
      errorClass: null,
    });
  });

  it('장애가 풀리면 다음 정리가 두 행을 모두 마무리한다 (한쪽만 끝난 불일치가 없다)', async () => {
    const rceptNo = await seedGenerating();
    await installFailTrigger('llm_call', 'test_fail_llm_update');
    await expectInjectedFailure(sweepSummaries(db, clock.now()));
    await dropTrigger('llm_call', 'test_fail_llm_update');
    const res = await sweepSummaries(db, clock.now());
    expect(res.leaseExpired).toBe(1);
    expect((await summaryOf(db, rceptNo))!.status).toBe('failed');
    expect((await llmCallsOf(db, rceptNo))[0]!.status).toBe('failed');
  });

  it('여러 행(3건)도 한 트랜잭션: 하나라도 실패하면 3건 모두 그대로', async () => {
    const ids = [await seedGenerating(), await seedGenerating(), await seedGenerating()];
    await installFailTrigger('llm_call', 'test_fail_llm_update');
    await expectInjectedFailure(sweepSummaries(db, clock.now()));
    for (const id of ids) expect((await summaryOf(db, id))!.status).toBe('generating');
    await dropTrigger('llm_call', 'test_fail_llm_update');
    expect((await sweepSummaries(db, clock.now())).leaseExpired).toBe(3);
  });

  it('활성 summary.generate 작업이 있는 generating 은 건드리지 않는다 (술어 재확인 유지)', async () => {
    const rceptNo = await seedGenerating();
    await db.execute(sql`
      INSERT INTO jobs (queue, status, dedupe_key, payload)
      VALUES ('summary.generate', 'queued', ${'summary:' + rceptNo}, ${JSON.stringify({ rceptNo })}::jsonb)
    `);
    expect((await sweepSummaries(db, clock.now())).leaseExpired).toBe(0);
    expect((await summaryOf(db, rceptNo))!.status).toBe('generating');
  });
});

describe('M6-19: 3단계 — 72시간 초과 요약 no_source(abandoned) 와 문서 not_found', () => {
  const old = () => new Date(clock.now().getTime() - SUMMARY_ABANDON_MS - 3_600_000);

  it('정상: 요약과 문서가 함께 포기 처리된다', async () => {
    const { rceptNo } = await seedSummaryAlert(db, clock, { createdAt: old() });
    const res = await sweepSummaries(db, clock.now());
    expect(res.abandoned).toBe(1);
    expect((await summaryOf(db, rceptNo))!).toMatchObject({
      status: 'no_source',
      errorClass: 'abandoned',
    });
    expect((await documentOf(db, rceptNo))!).toMatchObject({
      status: 'not_found',
      error: 'abandoned',
    });
  });

  it('filing_document 갱신이 실패하면 요약 행도 queued 그대로 (한 트랜잭션 롤백)', async () => {
    const { rceptNo } = await seedSummaryAlert(db, clock, { createdAt: old() });
    await installFailTrigger('filing_document', 'test_fail_doc_update');
    await expectInjectedFailure(sweepSummaries(db, clock.now()));
    const s = (await summaryOf(db, rceptNo))!;
    expect(s.status).toBe('queued');
    expect(s.errorClass).toBeNull();
    expect(s.completedAt).toBeNull();
    expect((await documentOf(db, rceptNo))!).toMatchObject({ status: 'pending', error: null });
  });

  it('장애가 풀리면 다음 정리가 둘 다 마무리한다', async () => {
    const { rceptNo } = await seedSummaryAlert(db, clock, { createdAt: old() });
    await installFailTrigger('filing_document', 'test_fail_doc_update');
    await expectInjectedFailure(sweepSummaries(db, clock.now()));
    await dropTrigger('filing_document', 'test_fail_doc_update');
    expect((await sweepSummaries(db, clock.now())).abandoned).toBe(1);
    expect((await summaryOf(db, rceptNo))!.status).toBe('no_source');
    expect((await documentOf(db, rceptNo))!.status).toBe('not_found');
  });

  it('72시간 이내(71시간)는 건드리지 않는다', async () => {
    const { rceptNo } = await seedSummaryAlert(db, clock, {
      createdAt: new Date(clock.now().getTime() - 71 * 3_600_000),
    });
    expect((await sweepSummaries(db, clock.now())).abandoned).toBe(0);
    expect((await summaryOf(db, rceptNo))!.status).toBe('queued');
  });

  it('document.fetch 가 실행 중인 요약은 건너뛴다 (술어 재확인 유지)', async () => {
    const { rceptNo } = await seedSummaryAlert(db, clock, { createdAt: old() });
    await db.execute(sql`
      UPDATE jobs SET status = 'running', locked_by = 'w', locked_until = ${new Date(clock.now().getTime() + 60_000)}
      WHERE dedupe_key = ${'document:' + rceptNo}
    `);
    expect((await sweepSummaries(db, clock.now())).abandoned).toBe(0);
    expect((await documentOf(db, rceptNo))!.status).toBe('pending');
  });
});

describe('M6-19: 잠금 순서 (교착 방지)', () => {
  it('정리 1단계와 생성 실패 트랜잭션(llm_call → filing_summary)이 동시에 돌아도 교착 없이 끝난다', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push(await seedGenerating());
    // 같은 행들을 llm_call → filing_summary 순서로 갱신하는 경쟁 트랜잭션을 정리와 동시에 반복 실행
    const rival = async () => {
      for (const id of ids) {
        await db.transaction(async (tx) => {
          await tx.execute(
            sql`SELECT id FROM llm_call WHERE rcept_no = ${id} AND purpose = 'filing_summary' FOR UPDATE`,
          );
          await tx.execute(
            sql`UPDATE filing_summary SET error_class = error_class WHERE rcept_no = ${id}`,
          );
        });
      }
    };
    const results = await Promise.allSettled([
      sweepSummaries(db, clock.now()),
      rival(),
      sweepSummaries(db, clock.now()),
      rival(),
    ]);
    expect(results.map((r) => r.status)).toEqual([
      'fulfilled',
      'fulfilled',
      'fulfilled',
      'fulfilled',
    ]);
    for (const id of ids) expect((await summaryOf(db, id))!.status).toBe('failed');
  });

  it('정리 3단계와 원문 저장 트랜잭션(filing_document → filing_summary)이 동시에 돌아도 교착 없이 끝난다', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      ids.push(
        (
          await seedSummaryAlert(db, clock, {
            createdAt: new Date(clock.now().getTime() - SUMMARY_ABANDON_MS - 3_600_000),
          })
        ).rceptNo,
      );
    }
    const rival = async () => {
      for (const id of ids) {
        await db.transaction(async (tx) => {
          await tx.execute(
            sql`SELECT status FROM filing_document WHERE rcept_no = ${id} FOR UPDATE`,
          );
          await tx.execute(
            sql`UPDATE filing_summary SET error_class = error_class WHERE rcept_no = ${id}`,
          );
        });
      }
    };
    const results = await Promise.allSettled([
      sweepSummaries(db, clock.now()),
      rival(),
      sweepSummaries(db, clock.now()),
      rival(),
    ]);
    expect(results.map((r) => r.status)).toEqual([
      'fulfilled',
      'fulfilled',
      'fulfilled',
      'fulfilled',
    ]);
    for (const id of ids) expect((await summaryOf(db, id))!.status).toBe('no_source');
  });
});
