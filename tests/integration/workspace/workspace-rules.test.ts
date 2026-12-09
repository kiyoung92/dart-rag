// AC3 / AC32: 워크스페이스 구성 규칙은 서버(서비스 + DB 제약)에서 강제된다.
// - 우리 회사 정확히 1곳, 경쟁사 0~10곳, 중복 금지, 우리 회사 ≠ 경쟁사
// - 위반마다 구체적인 오류 코드, 저장된 구성은 그대로
// - 동시 요청이 advisory lock 아래에서도 한도를 넘지 않음
// - 우리 회사 교체는 이전 구성원을 원자적으로 종료하고 이력을 남김 (AC32)
// - 구성원 추가마다 backfill.company 작업이 dedupe 키 backfill:<memberId> 로 등록됨
import { and, eq, isNull, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { corp } from '@/db/schema/master';
import { jobs } from '@/db/schema/ops';
import { workspaceMember } from '@/db/schema/workspace';
import {
  MAX_PEERS,
  WORKSPACE_ERROR_MESSAGES,
  addPeer,
  removePeer,
  setOurCompany,
} from '@/core/workspace/service';
import { getWorkspace } from '@/server/queries/workspace';
import { createFakeClock } from '../../support/clock';
import { corpCodeOf } from '../../support/corp-zip';
import { createTestDb, truncateAll } from '../../support/db';

const { db, close } = createTestDb({ max: 20 });
const clock = createFakeClock('2026-03-02T00:00:00.000Z');
const ctx = () => ({ now: clock.now(), actor: 'admin' });

/** 테스트 회사 코드: 1..30 */
const code = (n: number) => corpCodeOf(n);

beforeEach(async () => {
  clock.set('2026-03-02T00:00:00.000Z');
  await truncateAll(db);
  await db.insert(corp).values(
    Array.from({ length: 30 }, (_, i) => ({
      corpCode: code(i + 1),
      corpName: `테스트회사${i + 1}`,
      stockCode: String(100_000 + i + 1),
    })),
  );
});
afterAll(async () => close());

/** 저장된 구성 전체(구성원 + 작업)의 스냅샷 */
async function state() {
  const members = await db.select().from(workspaceMember).orderBy(workspaceMember.id);
  const queue = await db
    .select({
      id: jobs.id,
      queue: jobs.queue,
      dedupeKey: jobs.dedupeKey,
      payload: jobs.payload,
      status: jobs.status,
    })
    .from(jobs)
    .orderBy(jobs.id);
  return { members, queue };
}
const active = async () =>
  db
    .select()
    .from(workspaceMember)
    .where(isNull(workspaceMember.effectiveTo))
    .orderBy(workspaceMember.id);

async function expectRejected(promise: Promise<unknown>, code: string, status: number) {
  await expect(promise).rejects.toMatchObject({ code, status });
}

/** 위반이 일어난 뒤 저장된 구성이 바뀌지 않았음을 검증한다 */
async function expectUnchanged(fn: () => Promise<unknown>, code: string, status: number) {
  const before = await state();
  await expectRejected(fn(), code, status);
  expect(await state()).toEqual(before);
}

describe('우리 회사 지정 (AC3)', () => {
  it('처음 지정하면 활성 우리 회사 1곳이 생기고 backfill 작업이 dedupe 키와 함께 등록된다', async () => {
    const res = await setOurCompany(db, code(1), ctx());
    expect(res.endedMemberId).toBeNull();
    const act = await active();
    expect(act).toHaveLength(1);
    expect(act[0]).toMatchObject({
      id: res.memberId,
      corpCode: code(1),
      role: 'our',
      effectiveTo: null,
      backfillStatus: 'pending',
      createdBy: 'admin',
    });
    expect(act[0]!.effectiveFrom).toEqual(clock.now());

    const queued = (await state()).queue;
    expect(queued).toEqual([
      {
        id: res.backfillJobId,
        queue: 'backfill.company',
        dedupeKey: `backfill:${res.memberId}`,
        payload: { corpCode: code(1), memberId: res.memberId },
        status: 'queued',
      },
    ]);
  });

  it('마스터에 없는 회사는 404 corp_not_found 이고 구성은 그대로', async () => {
    await setOurCompany(db, code(1), ctx());
    await expectUnchanged(() => setOurCompany(db, '99999999', ctx()), 'corp_not_found', 404);
  });

  it('이미 우리 회사인 회사를 다시 지정하면 409 already_our_company', async () => {
    await setOurCompany(db, code(1), ctx());
    await expectUnchanged(() => setOurCompany(db, code(1), ctx()), 'already_our_company', 409);
  });

  it('현재 경쟁사인 회사를 우리 회사로 지정하면 409 is_current_peer (경쟁사 상태 유지)', async () => {
    await setOurCompany(db, code(1), ctx());
    await addPeer(db, code(2), ctx());
    await expectUnchanged(() => setOurCompany(db, code(2), ctx()), 'is_current_peer', 409);
    const act = await active();
    expect(act.map((m) => [m.corpCode, m.role])).toEqual([
      [code(1), 'our'],
      [code(2), 'peer'],
    ]);
  });

  it('경쟁사에서 제거한 회사는 이후 우리 회사가 될 수 있다', async () => {
    await setOurCompany(db, code(1), ctx());
    await addPeer(db, code(2), ctx());
    await removePeer(db, code(2), ctx());
    await expect(setOurCompany(db, code(2), ctx())).resolves.toMatchObject({
      endedMemberId: expect.any(Number),
    });
    expect((await active()).filter((m) => m.role === 'our').map((m) => m.corpCode)).toEqual([
      code(2),
    ]);
  });

  it('오류 메시지는 한국어이고 코드별로 구체적이다', async () => {
    await setOurCompany(db, code(1), ctx());
    await addPeer(db, code(2), ctx());
    const cases: Array<[() => Promise<unknown>, keyof typeof WORKSPACE_ERROR_MESSAGES]> = [
      [() => setOurCompany(db, code(1), ctx()), 'already_our_company'],
      [() => setOurCompany(db, code(2), ctx()), 'is_current_peer'],
      [() => addPeer(db, code(1), ctx()), 'is_our_company'],
      [() => addPeer(db, code(2), ctx()), 'duplicate_peer'],
      [() => removePeer(db, code(9), ctx()), 'not_a_peer'],
      [() => addPeer(db, '99999999', ctx()), 'corp_not_found'],
    ];
    const seen = new Set<string>();
    for (const [fn, key] of cases) {
      const err = await fn().catch((e: Error) => e);
      expect((err as Error).message).toBe(WORKSPACE_ERROR_MESSAGES[key]);
      expect((err as Error).message).toMatch(/[가-힣]/);
      seen.add((err as Error).message);
    }
    expect(seen.size).toBe(cases.length);
  });
});

describe('우리 회사 교체 (AC32)', () => {
  it('이전 우리 회사는 같은 시각에 종료되고 새 회사가 활성이며 이력이 남는다', async () => {
    const first = await setOurCompany(db, code(1), ctx());
    clock.advance(24 * 60 * 60 * 1000);
    const replaceAt = clock.now();
    const second = await setOurCompany(db, code(2), ctx());
    expect(second.endedMemberId).toBe(first.memberId);

    const all = await db.select().from(workspaceMember).orderBy(workspaceMember.id);
    expect(all).toHaveLength(2);
    const [old, current] = all;
    expect(old).toMatchObject({ id: first.memberId, corpCode: code(1), role: 'our' });
    expect(old!.effectiveTo).toEqual(replaceAt);
    expect(current).toMatchObject({
      id: second.memberId,
      corpCode: code(2),
      role: 'our',
      effectiveTo: null,
    });
    expect(current!.effectiveFrom).toEqual(replaceAt);
    // 이력 행은 삭제되지 않았고 원래 effective_from 도 그대로
    expect(old!.effectiveFrom.toISOString()).toBe('2026-03-02T00:00:00.000Z');

    // 새 구성원에 대한 backfill 작업이 새 dedupe 키로 등록
    const keys = (await state()).queue.map((j) => j.dedupeKey);
    expect(keys).toEqual([`backfill:${first.memberId}`, `backfill:${second.memberId}`]);

    const ws = await getWorkspace(db);
    expect(ws.our).toMatchObject({ corpCode: code(2), role: 'our', effectiveTo: null });
    expect(ws.isConfigured).toBe(true);
    expect(ws.history.map((h) => [h.corpCode, h.role])).toEqual([[code(1), 'our']]);
    expect(ws.history[0]!.effectiveTo).toBe(replaceAt.toISOString());
  });

  it('여러 번 교체해도 활성 우리 회사는 항상 1곳이고 경쟁사는 영향받지 않는다', async () => {
    await setOurCompany(db, code(1), ctx());
    await addPeer(db, code(10), ctx());
    for (const n of [2, 3, 4]) {
      clock.advance(1000);
      await setOurCompany(db, code(n), ctx());
      const act = await active();
      expect(act.filter((m) => m.role === 'our')).toHaveLength(1);
      expect(act.filter((m) => m.role === 'peer').map((m) => m.corpCode)).toEqual([code(10)]);
    }
    expect((await db.select().from(workspaceMember)).filter((m) => m.role === 'our')).toHaveLength(
      4,
    );
  });

  it('이전 우리 회사였던 회사를 경쟁사로 추가할 수 있다 (과거 이력은 별개)', async () => {
    await setOurCompany(db, code(1), ctx());
    clock.advance(1000);
    await setOurCompany(db, code(2), ctx());
    await expect(addPeer(db, code(1), ctx())).resolves.toBeDefined();
    expect((await active()).map((m) => [m.corpCode, m.role])).toEqual([
      [code(2), 'our'],
      [code(1), 'peer'],
    ]);
  });

  it('교체 도중 실패하면 전체가 롤백되어 이전 우리 회사가 그대로 활성이다 (원자성)', async () => {
    const first = await setOurCompany(db, code(1), ctx());
    // backfill 작업 INSERT 에서 실패하도록 임시 트리거를 건다 (이전 구성원 종료 후, 새 구성원 삽입 이후에 실패)
    await db.execute(sql`
      CREATE OR REPLACE FUNCTION test_fail_backfill_enqueue() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'forced failure for atomicity test' USING ERRCODE = 'P0001'; END;
      $$ LANGUAGE plpgsql`);
    await db.execute(
      sql`CREATE TRIGGER test_fail_backfill BEFORE INSERT ON jobs FOR EACH ROW EXECUTE FUNCTION test_fail_backfill_enqueue()`,
    );
    try {
      const before = await state();
      clock.advance(1000);
      await expect(setOurCompany(db, code(2), ctx())).rejects.toThrow();
      expect(await state()).toEqual(before);
      const act = await active();
      expect(act).toHaveLength(1);
      expect(act[0]).toMatchObject({ id: first.memberId, corpCode: code(1), effectiveTo: null });
    } finally {
      await db.execute(sql`DROP TRIGGER IF EXISTS test_fail_backfill ON jobs`);
      await db.execute(sql`DROP FUNCTION IF EXISTS test_fail_backfill_enqueue()`);
    }
  });
});

describe('경쟁사 규칙 (AC3)', () => {
  beforeEach(async () => {
    await setOurCompany(db, code(1), ctx());
  });

  it('경쟁사를 추가하면 201 대응 결과와 backfill 작업이 생긴다', async () => {
    const res = await addPeer(db, code(2), ctx());
    expect(res.endedMemberId).toBeNull();
    const peer = (await active()).find((m) => m.corpCode === code(2))!;
    expect(peer).toMatchObject({ id: res.memberId, role: 'peer', backfillStatus: 'pending' });
    const job = (await state()).queue.find((j) => j.id === res.backfillJobId)!;
    expect(job).toMatchObject({
      queue: 'backfill.company',
      dedupeKey: `backfill:${res.memberId}`,
      payload: { corpCode: code(2), memberId: res.memberId },
      status: 'queued',
    });
  });

  it('같은 회사를 두 번 추가하면 409 duplicate_peer', async () => {
    await addPeer(db, code(2), ctx());
    await expectUnchanged(() => addPeer(db, code(2), ctx()), 'duplicate_peer', 409);
  });

  it('우리 회사를 경쟁사로 추가하면 409 is_our_company', async () => {
    await expectUnchanged(() => addPeer(db, code(1), ctx()), 'is_our_company', 409);
  });

  it('마스터에 없는 회사는 404 corp_not_found', async () => {
    await expectUnchanged(() => addPeer(db, '99999999', ctx()), 'corp_not_found', 404);
  });

  it('경쟁사는 10곳까지, 11번째는 409 peer_limit_reached 이고 구성·작업 모두 그대로', async () => {
    for (let n = 2; n <= 1 + MAX_PEERS; n++) await addPeer(db, code(n), ctx());
    expect((await active()).filter((m) => m.role === 'peer')).toHaveLength(MAX_PEERS);
    const jobsBefore = (await state()).queue.length;
    await expectUnchanged(() => addPeer(db, code(20), ctx()), 'peer_limit_reached', 409);
    expect((await active()).filter((m) => m.role === 'peer')).toHaveLength(10);
    expect((await state()).queue).toHaveLength(jobsBefore);
  });

  it('한도에서도 중복/우리 회사 위반은 각자의 코드로 보고된다 (한도 오류에 가려지지 않음)', async () => {
    for (let n = 2; n <= 1 + MAX_PEERS; n++) await addPeer(db, code(n), ctx());
    await expectRejected(addPeer(db, code(2), ctx()), 'duplicate_peer', 409);
    await expectRejected(addPeer(db, code(1), ctx()), 'is_our_company', 409);
  });

  it('한도에서 한 곳을 제거하면 다시 추가할 수 있다', async () => {
    for (let n = 2; n <= 1 + MAX_PEERS; n++) await addPeer(db, code(n), ctx());
    await removePeer(db, code(5), ctx());
    await expect(addPeer(db, code(20), ctx())).resolves.toBeDefined();
    await expectRejected(addPeer(db, code(21), ctx()), 'peer_limit_reached', 409);
  });

  it('제거는 이력을 남기고(effective_to) 대상이 아니면 404 not_a_peer', async () => {
    const added = await addPeer(db, code(2), ctx());
    clock.advance(5000);
    const removedAt = clock.now();
    await expect(removePeer(db, code(2), ctx())).resolves.toEqual({
      endedMemberId: added.memberId,
    });
    const [row] = await db
      .select()
      .from(workspaceMember)
      .where(eq(workspaceMember.id, added.memberId));
    expect(row!.effectiveTo).toEqual(removedAt);

    await expectUnchanged(() => removePeer(db, code(2), ctx()), 'not_a_peer', 404);
    await expectUnchanged(() => removePeer(db, code(25), ctx()), 'not_a_peer', 404);
    // 우리 회사는 이 경로로 제거할 수 없다
    await expectUnchanged(() => removePeer(db, code(1), ctx()), 'not_a_peer', 404);
    expect((await active()).find((m) => m.role === 'our')?.corpCode).toBe(code(1));
  });

  it('제거 후 재추가는 새 구성원이며 새 backfill 작업(새 dedupe 키)이 등록되고 이력은 유지된다', async () => {
    const a = await addPeer(db, code(2), ctx());
    clock.advance(1000);
    await removePeer(db, code(2), ctx());
    clock.advance(1000);
    const b = await addPeer(db, code(2), ctx());
    expect(b.memberId).not.toBe(a.memberId);
    const keys = (await state()).queue
      .map((j) => j.dedupeKey)
      .filter((k) => k?.endsWith(`:${a.memberId}`) || k?.endsWith(`:${b.memberId}`));
    expect(keys).toEqual([`backfill:${a.memberId}`, `backfill:${b.memberId}`]);
    const rows = await db
      .select()
      .from(workspaceMember)
      .where(eq(workspaceMember.corpCode, code(2)));
    expect(rows).toHaveLength(2);
    expect(rows.filter((r) => r.effectiveTo === null)).toHaveLength(1);
  });
});

describe('DB 제약 (서비스를 우회한 쓰기에 대한 안전망)', () => {
  const base = { createdBy: 'test', backfillStatus: 'pending' as const };
  const t0 = new Date('2026-03-02T00:00:00.000Z');
  const pgCode = (err: unknown) => {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.code ?? e.cause?.code;
  };

  it('같은 회사의 활성 구성원 2건은 거부 (경쟁사 중복, 우리 회사 겸 경쟁사)', async () => {
    await db
      .insert(workspaceMember)
      .values({ ...base, corpCode: code(1), role: 'peer', effectiveFrom: t0 });
    const dupPeer = db
      .insert(workspaceMember)
      .values({ ...base, corpCode: code(1), role: 'peer', effectiveFrom: t0 });
    await expect(dupPeer).rejects.toSatisfy((e) => pgCode(e) === '23505');
    const ourAndPeer = db
      .insert(workspaceMember)
      .values({ ...base, corpCode: code(1), role: 'our', effectiveFrom: t0 });
    await expect(ourAndPeer).rejects.toSatisfy((e) => pgCode(e) === '23505');
  });

  it('활성 우리 회사 2곳은 거부', async () => {
    await db
      .insert(workspaceMember)
      .values({ ...base, corpCode: code(1), role: 'our', effectiveFrom: t0 });
    await expect(
      db
        .insert(workspaceMember)
        .values({ ...base, corpCode: code(2), role: 'our', effectiveFrom: t0 }),
    ).rejects.toSatisfy((e) => pgCode(e) === '23505');
  });

  it('종료된 이력과 활성 행은 같은 회사여도 공존, effective_to < effective_from 은 거부', async () => {
    await db.insert(workspaceMember).values({
      ...base,
      corpCode: code(1),
      role: 'peer',
      effectiveFrom: t0,
      effectiveTo: new Date(t0.getTime() + 1000),
    });
    await expect(
      db.insert(workspaceMember).values({
        ...base,
        corpCode: code(1),
        role: 'peer',
        effectiveFrom: new Date(t0.getTime() + 2000),
      }),
    ).resolves.toBeDefined();
    await expect(
      db.insert(workspaceMember).values({
        ...base,
        corpCode: code(3),
        role: 'peer',
        effectiveFrom: t0,
        effectiveTo: new Date(t0.getTime() - 1),
      }),
    ).rejects.toSatisfy((e) => pgCode(e) === '23514');
  });

  it('알 수 없는 역할과 존재하지 않는 회사(FK)는 거부', async () => {
    await expect(
      db
        .insert(workspaceMember)
        .values({ ...base, corpCode: code(1), role: 'boss' as 'our', effectiveFrom: t0 }),
    ).rejects.toSatisfy((e) => pgCode(e) === '23514');
    await expect(
      db
        .insert(workspaceMember)
        .values({ ...base, corpCode: '99999999', role: 'peer', effectiveFrom: t0 }),
    ).rejects.toSatisfy((e) => pgCode(e) === '23503');
  });
});

describe('동시성 (advisory lock 아래에서도 한도 유지)', () => {
  it('서로 다른 회사 15곳을 동시에 경쟁사로 추가해도 정확히 10곳만 성공한다', async () => {
    await setOurCompany(db, code(1), ctx());
    const targets = Array.from({ length: 15 }, (_, i) => code(i + 2));
    const results = await Promise.allSettled(targets.map((c) => addPeer(db, c, ctx())));
    const ok = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(ok).toHaveLength(MAX_PEERS);
    expect(failed).toHaveLength(5);
    for (const f of failed)
      expect(f.reason).toMatchObject({ code: 'peer_limit_reached', status: 409 });
    const peers = (await active()).filter((m) => m.role === 'peer');
    expect(peers).toHaveLength(MAX_PEERS);
    // 실패한 요청은 작업을 남기지 않는다: our 1 + peers 10
    expect((await state()).queue).toHaveLength(1 + MAX_PEERS);
  });

  it('같은 회사를 동시에 8번 추가하면 1번만 성공하고 나머지는 duplicate_peer', async () => {
    await setOurCompany(db, code(1), ctx());
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () => addPeer(db, code(2), ctx())),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results) {
      if (r.status === 'rejected') expect(r.reason).toMatchObject({ code: 'duplicate_peer' });
    }
    expect((await active()).filter((m) => m.corpCode === code(2))).toHaveLength(1);
  });

  it('우리 회사를 서로 다른 회사로 동시에 5번 지정해도 활성 우리 회사는 정확히 1곳', async () => {
    const results = await Promise.allSettled(
      [1, 2, 3, 4, 5].map((n) => setOurCompany(db, code(n), ctx())),
    );
    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
    const all = await db.select().from(workspaceMember);
    expect(all).toHaveLength(5);
    expect(all.filter((m) => m.role === 'our' && m.effectiveTo === null)).toHaveLength(1);
    expect(all.filter((m) => m.effectiveTo !== null)).toHaveLength(4);
  });

  it('같은 회사를 우리 회사와 경쟁사로 동시에 지정하면 하나만 성공한다', async () => {
    await setOurCompany(db, code(1), ctx());
    const results = await Promise.allSettled([
      setOurCompany(db, code(2), ctx()),
      addPeer(db, code(2), ctx()),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const act = (await active()).filter((m) => m.corpCode === code(2));
    expect(act).toHaveLength(1);
  });

  it('경쟁사 제거와 추가가 동시에 와도 한도(10)를 넘지 않는다', async () => {
    await setOurCompany(db, code(1), ctx());
    for (let n = 2; n <= 11; n++) await addPeer(db, code(n), ctx());
    const results = await Promise.allSettled([
      removePeer(db, code(2), ctx()),
      addPeer(db, code(20), ctx()),
      addPeer(db, code(21), ctx()),
      addPeer(db, code(22), ctx()),
    ]);
    // 제거는 항상 성공, 추가는 락 순서에 따라 0 또는 1건만 성공 (나머지는 peer_limit_reached)
    expect(results[0]!.status).toBe('fulfilled');
    const addOk = results.slice(1).filter((r) => r.status === 'fulfilled').length;
    expect(addOk).toBeLessThanOrEqual(1);
    for (const r of results.slice(1)) {
      if (r.status === 'rejected') expect(r.reason).toMatchObject({ code: 'peer_limit_reached' });
    }
    const peers = (await active()).filter((m) => m.role === 'peer');
    expect(peers).toHaveLength(MAX_PEERS - 1 + addOk);
    const { n } = (
      await db.execute(
        sql`SELECT count(*)::int AS n FROM workspace_member WHERE role='peer' AND effective_to IS NULL`,
      )
    ).rows[0] as { n: number };
    expect(n).toBeLessThanOrEqual(MAX_PEERS);
  });
});

describe('읽기 모델 getWorkspace', () => {
  it('빈 워크스페이스는 isConfigured=false', async () => {
    expect(await getWorkspace(db)).toMatchObject({
      our: null,
      peers: [],
      history: [],
      isConfigured: false,
      peerLimit: 10,
    });
  });

  it('현재 구성과 이력을 분리해서 돌려준다', async () => {
    await setOurCompany(db, code(1), ctx());
    await addPeer(db, code(2), ctx());
    await addPeer(db, code(3), ctx());
    clock.advance(1000);
    await removePeer(db, code(3), ctx());
    const ws = await getWorkspace(db);
    expect(ws.our?.corpCode).toBe(code(1));
    expect(ws.peers.map((p) => p.corpCode)).toEqual([code(2)]);
    expect(ws.history.map((h) => h.corpCode)).toEqual([code(3)]);
    expect(ws.history[0]!.effectiveTo).not.toBeNull();
    expect(ws.our).toMatchObject({
      corpName: '테스트회사1',
      stockCode: '100001',
      backfillStatus: 'pending',
    });
  });

  it('활성 구성원 조회가 종료된 행을 포함하지 않는다', async () => {
    await setOurCompany(db, code(1), ctx());
    clock.advance(1000);
    await setOurCompany(db, code(2), ctx());
    const act = await db
      .select()
      .from(workspaceMember)
      .where(and(eq(workspaceMember.role, 'our'), isNull(workspaceMember.effectiveTo)));
    expect(act.map((m) => m.corpCode)).toEqual([code(2)]);
  });
});
