// AC3 / AC5 / AC32 (WL2~WL6): 관심 회사 규칙은 서버(서비스 + DB 제약)에서 강제된다.
// - 활성 관심 회사 0~11곳 (한도는 추가할 때만 검사, 기존 행은 자동으로 줄이지 않음), 중복 금지, 마스터에 있는 회사만
// - 위반마다 구체적인 오류 코드, 저장된 구성은 그대로
// - 제외는 이력을 남기고, 재추가는 새 구성원이며 대량보유 알림 설정은 기본값(꺼짐)으로 시작
// - 대량보유 알림 설정 변경은 멱등이며 활성 관심 회사에만 가능
// - 동시 요청이 advisory lock 아래에서도 한도를 넘지 않음
// - 구성원 추가마다 backfill.company 작업이 dedupe 키 backfill:<memberId> 로 등록됨
import { eq, isNull, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { corp } from '@/db/schema/master';
import { adminAuditLog, jobs } from '@/db/schema/ops';
import { workspaceMember } from '@/db/schema/workspace';
import {
  DEFAULT_LARGE_HOLDING_ALERT,
  MAX_WATCHED_COMPANIES,
  WORKSPACE_ERROR_MESSAGES,
  addCompany,
  removeCompany,
  setLargeHoldingAlert,
} from '@/core/workspace/service';
import { WATCHLIST_LIMIT } from '@/server/contracts';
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

/** 활성 관심 회사를 n곳(1..n) 채운다 */
async function fill(n: number) {
  for (let i = 1; i <= n; i++) await addCompany(db, code(i), ctx());
}

describe('상수와 계약 (WL3)', () => {
  it('서버 계약의 WATCHLIST_LIMIT 는 서비스의 MAX_WATCHED_COMPANIES(11) 와 같다', () => {
    expect(MAX_WATCHED_COMPANIES).toBe(11);
    expect(WATCHLIST_LIMIT).toBe(MAX_WATCHED_COMPANIES);
  });

  it('새 관심 회사의 대량보유 알림 기본값은 꺼짐이다 (사용자 결정 1)', () => {
    expect(DEFAULT_LARGE_HOLDING_ALERT).toBe(false);
  });
});

describe('관심 회사 추가 (AC3, WL2, WL4)', () => {
  it('추가하면 활성 구성원이 생기고 대량보유 알림은 꺼짐, backfill 작업이 dedupe 키와 함께 등록된다', async () => {
    const res = await addCompany(db, code(1), ctx());
    const act = await active();
    expect(act).toHaveLength(1);
    expect(act[0]).toMatchObject({
      id: res.memberId,
      corpCode: code(1),
      largeHoldingAlert: false,
      effectiveTo: null,
      backfillStatus: 'pending',
      createdBy: 'admin',
    });
    expect(act[0]!.effectiveFrom).toEqual(clock.now());
    expect(act[0]).not.toHaveProperty('role');

    expect((await state()).queue).toEqual([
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
    await addCompany(db, code(1), ctx());
    await expectUnchanged(() => addCompany(db, '99999999', ctx()), 'corp_not_found', 404);
  });

  it('같은 회사를 두 번 추가하면 409 already_watched 이고 구성·작업은 그대로', async () => {
    await addCompany(db, code(1), ctx());
    await expectUnchanged(() => addCompany(db, code(1), ctx()), 'already_watched', 409);
  });

  it('여러 회사를 추가하면 모두 같은 단일 목록에 들어가고 등록 순서로 조회된다', async () => {
    for (const n of [3, 1, 2]) {
      clock.advance(1000);
      await addCompany(db, code(n), ctx());
    }
    const ws = await getWorkspace(db);
    expect(ws.companies.map((c) => c.corpCode)).toEqual([code(3), code(1), code(2)]);
    expect(ws.companies.every((c) => c.largeHoldingAlert === false)).toBe(true);
  });

  it('오류 메시지는 한국어이고 코드별로 구체적이다', async () => {
    await addCompany(db, code(1), ctx());
    const cases: Array<[() => Promise<unknown>, keyof typeof WORKSPACE_ERROR_MESSAGES]> = [
      [() => addCompany(db, code(1), ctx()), 'already_watched'],
      [() => addCompany(db, '99999999', ctx()), 'corp_not_found'],
      [() => removeCompany(db, code(9), ctx()), 'not_watched'],
      [() => setLargeHoldingAlert(db, code(9), true, ctx()), 'not_watched'],
    ];
    const seen = new Set<string>();
    for (const [fn, key] of cases) {
      const err = await fn().catch((e: Error) => e);
      expect((err as Error).message).toBe(WORKSPACE_ERROR_MESSAGES[key]);
      expect((err as Error).message).toMatch(/[가-힣]/);
      seen.add((err as Error).message);
    }
    // already_watched / corp_not_found / not_watched 는 서로 다른 메시지 (not_watched 는 두 케이스가 공유)
    expect(seen.size).toBe(3);
    expect(WORKSPACE_ERROR_MESSAGES.watchlist_limit_reached).toBe(
      '관심 회사는 최대 11곳까지 등록할 수 있습니다.',
    );
    for (const m of Object.values(WORKSPACE_ERROR_MESSAGES)) {
      expect(m).not.toMatch(/우리 회사|경쟁사|자사/);
    }
  });
});

describe('최대 11곳 (WL3)', () => {
  it('11곳까지 추가할 수 있고 12번째는 409 watchlist_limit_reached 이며 구성·작업 모두 그대로', async () => {
    await fill(MAX_WATCHED_COMPANIES);
    expect(await active()).toHaveLength(11);
    const jobsBefore = (await state()).queue.length;
    expect(jobsBefore).toBe(11);
    await expectUnchanged(() => addCompany(db, code(20), ctx()), 'watchlist_limit_reached', 409);
    expect(await active()).toHaveLength(11);
    expect((await state()).queue).toHaveLength(jobsBefore);
  });

  it('한도에서도 중복/미존재 위반은 각자의 코드로 보고된다 (한도 오류에 가려지지 않음)', async () => {
    await fill(MAX_WATCHED_COMPANIES);
    await expectRejected(addCompany(db, code(2), ctx()), 'already_watched', 409);
    await expectRejected(addCompany(db, '99999999', ctx()), 'corp_not_found', 404);
  });

  it('한도에서 한 곳을 제외하면 다시 추가할 수 있고 그 다음은 다시 한도 오류', async () => {
    await fill(MAX_WATCHED_COMPANIES);
    await removeCompany(db, code(5), ctx());
    await expect(addCompany(db, code(20), ctx())).resolves.toBeDefined();
    await expectRejected(addCompany(db, code(21), ctx()), 'watchlist_limit_reached', 409);
    expect(await active()).toHaveLength(11);
  });

  it('한도는 추가할 때만 검사된다: 11곳을 넘어 저장된 기존 행(마이그레이션 등)은 자동으로 줄지 않는다', async () => {
    // 서비스를 우회해 12곳을 직접 넣는다 (한도 변경 전 데이터 가정)
    const base = { createdBy: 'test', backfillStatus: 'done' as const };
    await db.insert(workspaceMember).values(
      Array.from({ length: 12 }, (_, i) => ({
        ...base,
        corpCode: code(i + 1),
        effectiveFrom: clock.now(),
      })),
    );
    const before = await state();
    await expectRejected(addCompany(db, code(20), ctx()), 'watchlist_limit_reached', 409);
    // 제외·토글은 한도와 무관하게 동작하고 다른 행을 건드리지 않는다
    await expect(setLargeHoldingAlert(db, code(1), true, ctx())).resolves.toMatchObject({
      changed: true,
    });
    expect(await active()).toHaveLength(12);
    await removeCompany(db, code(12), ctx());
    expect(await active()).toHaveLength(11);
    // 추가 거부 시점의 행들은 그대로였다
    expect(before.members).toHaveLength(12);
    expect(before.members.every((m) => m.effectiveTo === null)).toBe(true);
    // 11곳이 되었으므로 여전히 추가는 불가능 (사용자가 한 곳 더 제외해야 함)
    await expectRejected(addCompany(db, code(20), ctx()), 'watchlist_limit_reached', 409);
  });

  it('마이그레이션된 1+10 구성(11곳)은 그대로 유지되고 추가는 먼저 제외한 뒤에만 가능하다', async () => {
    const base = { createdBy: 'migrated', backfillStatus: 'done' as const };
    await db.insert(workspaceMember).values(
      Array.from({ length: 11 }, (_, i) => ({
        ...base,
        corpCode: code(i + 1),
        largeHoldingAlert: i === 0, // 예전 우리 회사 1곳만 켜짐
        effectiveFrom: clock.now(),
      })),
    );
    const ws = await getWorkspace(db);
    expect(ws.companies).toHaveLength(11);
    expect(ws.companyLimit).toBe(11);
    expect(ws.companies.filter((c) => c.largeHoldingAlert).map((c) => c.corpCode)).toEqual([
      code(1),
    ]);
    await expectRejected(addCompany(db, code(20), ctx()), 'watchlist_limit_reached', 409);
    // 예전 "우리 회사" 였던 행도 제외할 수 있다
    await expect(removeCompany(db, code(1), ctx())).resolves.toBeDefined();
    await expect(addCompany(db, code(20), ctx())).resolves.toBeDefined();
    expect(await active()).toHaveLength(11);
  });
});

describe('관심 회사 제외 (AC5, WL5)', () => {
  it('제외는 이력을 남기고(effective_to) 대상이 아니면 404 not_watched', async () => {
    const added = await addCompany(db, code(2), ctx());
    clock.advance(5000);
    const removedAt = clock.now();
    await expect(removeCompany(db, code(2), ctx())).resolves.toEqual({
      endedMemberId: added.memberId,
    });
    const [row] = await db
      .select()
      .from(workspaceMember)
      .where(eq(workspaceMember.id, added.memberId));
    expect(row!.effectiveTo).toEqual(removedAt);
    // 이력 행은 삭제되지 않았고 원래 effective_from 도 그대로
    expect(row!.effectiveFrom.toISOString()).toBe('2026-03-02T00:00:00.000Z');

    await expectUnchanged(() => removeCompany(db, code(2), ctx()), 'not_watched', 404);
    await expectUnchanged(() => removeCompany(db, code(25), ctx()), 'not_watched', 404);
  });

  it('첫 번째로 등록한 회사를 포함해 어느 활성 회사든 제외할 수 있고 다른 회사는 영향받지 않는다', async () => {
    await fill(3);
    await removeCompany(db, code(1), ctx());
    expect((await active()).map((m) => m.corpCode)).toEqual([code(2), code(3)]);
    await removeCompany(db, code(2), ctx());
    await removeCompany(db, code(3), ctx());
    expect(await active()).toHaveLength(0);
    expect(await db.select().from(workspaceMember)).toHaveLength(3);
    // 최소 0곳: 비어 있는 상태도 유효하다
    const ws = await getWorkspace(db);
    expect(ws.isConfigured).toBe(false);
    expect(ws.companies).toEqual([]);
    expect(ws.history).toHaveLength(3);
  });

  it('제외 후 재추가는 새 구성원이며 새 backfill 작업(새 dedupe 키)이 등록되고 이력은 유지된다', async () => {
    const a = await addCompany(db, code(2), ctx());
    clock.advance(1000);
    await removeCompany(db, code(2), ctx());
    clock.advance(1000);
    const b = await addCompany(db, code(2), ctx());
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

  it('제외 후 재추가하면 대량보유 알림 설정은 기본값(꺼짐)으로 되돌아간다 (사용자 결정 2)', async () => {
    await addCompany(db, code(2), ctx());
    await setLargeHoldingAlert(db, code(2), true, ctx());
    expect((await active())[0]!.largeHoldingAlert).toBe(true);
    clock.advance(1000);
    await removeCompany(db, code(2), ctx());
    clock.advance(1000);
    await addCompany(db, code(2), ctx());
    const rows = await db
      .select()
      .from(workspaceMember)
      .where(eq(workspaceMember.corpCode, code(2)))
      .orderBy(workspaceMember.id);
    expect(rows.map((r) => [r.largeHoldingAlert, r.effectiveTo === null])).toEqual([
      [true, false], // 이력 행은 종료 당시 설정을 그대로 보존
      [false, true], // 새 구성원은 기본값
    ]);
  });
});

describe('대량보유 알림 설정 (WL6)', () => {
  it('켜고 끌 수 있고 해당 회사만 바뀐다', async () => {
    await fill(3);
    await expect(setLargeHoldingAlert(db, code(2), true, ctx())).resolves.toMatchObject({
      changed: true,
    });
    expect((await active()).map((m) => [m.corpCode, m.largeHoldingAlert])).toEqual([
      [code(1), false],
      [code(2), true],
      [code(3), false],
    ]);
    await expect(setLargeHoldingAlert(db, code(2), false, ctx())).resolves.toMatchObject({
      changed: true,
    });
    expect((await active()).every((m) => m.largeHoldingAlert === false)).toBe(true);
  });

  it('같은 값으로 반복해도 멱등이다 (changed=false, 쓰기 없음)', async () => {
    const added = await addCompany(db, code(1), ctx());
    await setLargeHoldingAlert(db, code(1), true, ctx());
    const before = await state();
    for (let i = 0; i < 3; i++) {
      await expect(setLargeHoldingAlert(db, code(1), true, ctx())).resolves.toEqual({
        memberId: added.memberId,
        changed: false,
      });
    }
    expect(await state()).toEqual(before);
    // 이미 꺼진 상태에서 끄기도 변화 없음
    await addCompany(db, code(2), ctx());
    await expect(setLargeHoldingAlert(db, code(2), false, ctx())).resolves.toMatchObject({
      changed: false,
    });
  });

  it('활성 관심 회사가 아니면(미등록·이미 제외) 404 not_watched 이고 구성은 그대로', async () => {
    await addCompany(db, code(1), ctx());
    clock.advance(1000);
    await removeCompany(db, code(1), ctx());
    await expectUnchanged(() => setLargeHoldingAlert(db, code(1), true, ctx()), 'not_watched', 404);
    await expectUnchanged(() => setLargeHoldingAlert(db, code(9), true, ctx()), 'not_watched', 404);
  });

  it('설정 변경은 backfill 작업을 만들지 않고 구성원 기간·상태도 건드리지 않는다', async () => {
    await addCompany(db, code(1), ctx());
    const before = await state();
    clock.advance(60_000);
    await setLargeHoldingAlert(db, code(1), true, ctx());
    const after = await state();
    expect(after.queue).toEqual(before.queue);
    expect(after.members[0]).toEqual({ ...before.members[0]!, largeHoldingAlert: true });
  });
});

describe('DB 제약 (서비스를 우회한 쓰기에 대한 안전망)', () => {
  const base = { createdBy: 'test', backfillStatus: 'pending' as const };
  const t0 = new Date('2026-03-02T00:00:00.000Z');
  const pgCode = (err: unknown) => {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.code ?? e.cause?.code;
  };

  it('같은 회사의 활성 구성원 2건은 거부 (설정 값이 달라도)', async () => {
    await db.insert(workspaceMember).values({ ...base, corpCode: code(1), effectiveFrom: t0 });
    await expect(
      db.insert(workspaceMember).values({ ...base, corpCode: code(1), effectiveFrom: t0 }),
    ).rejects.toSatisfy((e) => pgCode(e) === '23505');
    await expect(
      db
        .insert(workspaceMember)
        .values({ ...base, corpCode: code(1), largeHoldingAlert: true, effectiveFrom: t0 }),
    ).rejects.toSatisfy((e) => pgCode(e) === '23505');
  });

  it('서로 다른 회사의 활성 구성원은 설정과 무관하게 여러 곳 공존할 수 있다 (특별한 한 곳이 없음)', async () => {
    await db.insert(workspaceMember).values([
      { ...base, corpCode: code(1), largeHoldingAlert: true, effectiveFrom: t0 },
      { ...base, corpCode: code(2), largeHoldingAlert: true, effectiveFrom: t0 },
      { ...base, corpCode: code(3), effectiveFrom: t0 },
    ]);
    expect((await active()).filter((m) => m.largeHoldingAlert)).toHaveLength(2);
  });

  it('종료된 이력과 활성 행은 같은 회사여도 공존, effective_to < effective_from 은 거부', async () => {
    await db.insert(workspaceMember).values({
      ...base,
      corpCode: code(1),
      effectiveFrom: t0,
      effectiveTo: new Date(t0.getTime() + 1000),
    });
    await expect(
      db.insert(workspaceMember).values({
        ...base,
        corpCode: code(1),
        effectiveFrom: new Date(t0.getTime() + 2000),
      }),
    ).resolves.toBeDefined();
    await expect(
      db.insert(workspaceMember).values({
        ...base,
        corpCode: code(3),
        effectiveFrom: t0,
        effectiveTo: new Date(t0.getTime() - 1),
      }),
    ).rejects.toSatisfy((e) => pgCode(e) === '23514');
  });

  it('존재하지 않는 회사(FK)는 거부', async () => {
    await expect(
      db.insert(workspaceMember).values({ ...base, corpCode: '99999999', effectiveFrom: t0 }),
    ).rejects.toSatisfy((e) => pgCode(e) === '23503');
  });

  it('role 컬럼은 더 이상 없다 (WL1)', async () => {
    await expect(
      db.execute(sql`INSERT INTO workspace_member (corp_code, role, effective_from, backfill_status, created_by)
        VALUES (${code(1)}, 'our', ${t0.toISOString()}, 'pending', 'test')`),
    ).rejects.toSatisfy((e) => pgCode(e) === '42703');
  });
});

describe('동시성 (advisory lock 아래에서도 한도 유지)', () => {
  it('서로 다른 회사 15곳을 빈 목록에 동시에 추가해도 정확히 11곳만 성공한다', async () => {
    const targets = Array.from({ length: 15 }, (_, i) => code(i + 1));
    const results = await Promise.allSettled(targets.map((c) => addCompany(db, c, ctx())));
    const ok = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(ok).toHaveLength(MAX_WATCHED_COMPANIES);
    expect(failed).toHaveLength(4);
    for (const f of failed) {
      expect(f.reason).toMatchObject({ code: 'watchlist_limit_reached', status: 409 });
    }
    expect(await active()).toHaveLength(MAX_WATCHED_COMPANIES);
    // 실패한 요청은 작업을 남기지 않는다
    expect((await state()).queue).toHaveLength(MAX_WATCHED_COMPANIES);
  });

  it('같은 회사를 동시에 8번 추가하면 1번만 성공하고 나머지는 already_watched', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () => addCompany(db, code(2), ctx())),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results) {
      if (r.status === 'rejected') expect(r.reason).toMatchObject({ code: 'already_watched' });
    }
    expect((await active()).filter((m) => m.corpCode === code(2))).toHaveLength(1);
    expect((await state()).queue).toHaveLength(1);
  });

  it('제외와 추가가 동시에 와도 한도(11)를 넘지 않는다', async () => {
    await fill(MAX_WATCHED_COMPANIES);
    const results = await Promise.allSettled([
      removeCompany(db, code(2), ctx()),
      addCompany(db, code(20), ctx()),
      addCompany(db, code(21), ctx()),
      addCompany(db, code(22), ctx()),
    ]);
    // 제외는 항상 성공, 추가는 락 순서에 따라 0 또는 1건만 성공 (나머지는 watchlist_limit_reached)
    expect(results[0]!.status).toBe('fulfilled');
    const addOk = results.slice(1).filter((r) => r.status === 'fulfilled').length;
    expect(addOk).toBeLessThanOrEqual(1);
    for (const r of results.slice(1)) {
      if (r.status === 'rejected') {
        expect(r.reason).toMatchObject({ code: 'watchlist_limit_reached' });
      }
    }
    expect(await active()).toHaveLength(MAX_WATCHED_COMPANIES - 1 + addOk);
    const { n } = (
      await db.execute(
        sql`SELECT count(*)::int AS n FROM workspace_member WHERE effective_to IS NULL`,
      )
    ).rows[0] as { n: number };
    expect(n).toBeLessThanOrEqual(MAX_WATCHED_COMPANIES);
  });

  it('같은 회사에 대한 동시 제외는 1번만 성공하고 나머지는 not_watched', async () => {
    await addCompany(db, code(1), ctx());
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => removeCompany(db, code(1), ctx())),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results) {
      if (r.status === 'rejected') expect(r.reason).toMatchObject({ code: 'not_watched' });
    }
    expect(await active()).toHaveLength(0);
  });

  it('토글과 제외가 동시에 와도 일관된 결과 (제외 후 토글은 not_watched, 행은 하나뿐)', async () => {
    await addCompany(db, code(1), ctx());
    const results = await Promise.allSettled([
      setLargeHoldingAlert(db, code(1), true, ctx()),
      removeCompany(db, code(1), ctx()),
      setLargeHoldingAlert(db, code(1), false, ctx()),
    ]);
    expect(results[1]!.status).toBe('fulfilled');
    for (const r of [results[0]!, results[2]!]) {
      if (r.status === 'rejected') expect(r.reason).toMatchObject({ code: 'not_watched' });
    }
    expect(await active()).toHaveLength(0);
    expect(await db.select().from(workspaceMember)).toHaveLength(1);
  });

  it('서로 다른 회사의 동시 토글은 모두 반영된다', async () => {
    await fill(5);
    await Promise.all([1, 2, 3, 4, 5].map((n) => setLargeHoldingAlert(db, code(n), true, ctx())));
    expect((await active()).every((m) => m.largeHoldingAlert)).toBe(true);
  });
});

describe('도중 실패 시 롤백 (원자성)', () => {
  it('backfill 작업 등록이 실패하면 구성원 추가도 함께 롤백된다', async () => {
    await addCompany(db, code(1), ctx());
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
      await expect(addCompany(db, code(2), ctx())).rejects.toThrow();
      expect(await state()).toEqual(before);
      expect(await active()).toHaveLength(1);
    } finally {
      await db.execute(sql`DROP TRIGGER IF EXISTS test_fail_backfill ON jobs`);
      await db.execute(sql`DROP FUNCTION IF EXISTS test_fail_backfill_enqueue()`);
    }
  });
});

describe('읽기 모델 getWorkspace', () => {
  it('빈 워크스페이스는 isConfigured=false', async () => {
    expect(await getWorkspace(db)).toEqual({
      companies: [],
      history: [],
      isConfigured: false,
      companyLimit: 11,
    });
  });

  it('현재 구성과 이력을 분리해서 돌려준다 (role 없음, largeHoldingAlert 포함)', async () => {
    await addCompany(db, code(1), ctx());
    await addCompany(db, code(2), ctx());
    await addCompany(db, code(3), ctx());
    await setLargeHoldingAlert(db, code(2), true, ctx());
    clock.advance(1000);
    await removeCompany(db, code(3), ctx());
    const ws = await getWorkspace(db);
    expect(ws.companies.map((p) => [p.corpCode, p.largeHoldingAlert])).toEqual([
      [code(1), false],
      [code(2), true],
    ]);
    expect(ws.history.map((h) => h.corpCode)).toEqual([code(3)]);
    expect(ws.history[0]!.effectiveTo).not.toBeNull();
    expect(ws.companies[0]).toMatchObject({
      corpName: '테스트회사1',
      stockCode: '100001',
      backfillStatus: 'pending',
    });
    expect(ws).not.toHaveProperty('our');
    expect(ws).not.toHaveProperty('peers');
    expect(ws.companies[0]).not.toHaveProperty('role');
    expect(ws.isConfigured).toBe(true);
    expect(ws.companyLimit).toBe(11);
  });

  it('활성 구성원 조회가 종료된 행을 포함하지 않고 이력은 최근 종료순이다', async () => {
    await addCompany(db, code(1), ctx());
    await addCompany(db, code(2), ctx());
    clock.advance(1000);
    await removeCompany(db, code(1), ctx());
    clock.advance(1000);
    await removeCompany(db, code(2), ctx());
    const ws = await getWorkspace(db);
    expect(ws.companies).toEqual([]);
    expect(ws.history.map((h) => h.corpCode)).toEqual([code(2), code(1)]);
  });
});

// H3 (ADR-034): 대량보유 알림 설정 변경 감사 기록 (admin_audit_log)
describe('H3: 대량보유 알림 설정 변경 감사 기록', () => {
  const audits = () => db.select().from(adminAuditLog).orderBy(adminAuditLog.id);

  it('실제로 값이 바뀌면 정확히 1행: action·actor·target·detail{memberId,from,to}·occurred_at=ctx.now', async () => {
    const added = await addCompany(db, code(1), ctx());
    clock.advance(5_000);
    const at = clock.now();
    const res = await setLargeHoldingAlert(db, code(1), true, { now: at, actor: 'admin' });
    expect(res).toEqual({ memberId: added.memberId, changed: true });
    const rows = await audits();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: 'workspace.large_holding_alert_set',
      actor: 'admin',
      target: code(1),
      detail: { memberId: added.memberId, from: false, to: true },
    });
    expect(rows[0]!.occurredAt.getTime()).toBe(at.getTime());
  });

  it('끄기도 기록한다 (from=true → to=false), 변경마다 1행씩 쌓인다', async () => {
    const added = await addCompany(db, code(1), ctx());
    await setLargeHoldingAlert(db, code(1), true, ctx());
    clock.advance(1_000);
    await setLargeHoldingAlert(db, code(1), false, ctx());
    const rows = await audits();
    expect(rows.map((r) => r.detail)).toEqual([
      { memberId: added.memberId, from: false, to: true },
      { memberId: added.memberId, from: true, to: false },
    ]);
  });

  it('같은 값 재요청(멱등)은 기록하지 않는다', async () => {
    await addCompany(db, code(1), ctx());
    await setLargeHoldingAlert(db, code(1), false, ctx()); // 기본값과 같음
    expect(await audits()).toHaveLength(0);
    await setLargeHoldingAlert(db, code(1), true, ctx());
    await setLargeHoldingAlert(db, code(1), true, ctx());
    expect(await audits()).toHaveLength(1);
  });

  it('관심 회사가 아니면 404(not_watched) 이고 기록이 없다', async () => {
    await expect(setLargeHoldingAlert(db, code(9), true, ctx())).rejects.toMatchObject({
      code: 'not_watched',
    });
    await addCompany(db, code(1), ctx());
    clock.advance(1_000);
    await removeCompany(db, code(1), ctx());
    await expect(setLargeHoldingAlert(db, code(1), true, ctx())).rejects.toMatchObject({
      code: 'not_watched',
    });
    expect(await audits()).toHaveLength(0);
  });

  it('감사 행 기록이 실패하면 설정 변경도 함께 롤백된다 (같은 트랜잭션)', async () => {
    await addCompany(db, code(1), ctx());
    const before = await state();
    await db.execute(sql`
      CREATE FUNCTION test_audit_fail() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'audit insert failed (test)'; END $$`);
    await db.execute(sql`
      CREATE TRIGGER test_audit_fail_trg BEFORE INSERT ON admin_audit_log
      FOR EACH ROW EXECUTE FUNCTION test_audit_fail()`);
    try {
      await expect(setLargeHoldingAlert(db, code(1), true, ctx())).rejects.toThrow();
    } finally {
      await db.execute(sql`DROP TRIGGER IF EXISTS test_audit_fail_trg ON admin_audit_log`);
      await db.execute(sql`DROP FUNCTION IF EXISTS test_audit_fail()`);
    }
    expect(await audits()).toHaveLength(0);
    expect(await state()).toEqual(before);
    expect((await state()).members[0]!.largeHoldingAlert).toBe(false);
  });

  it('재추가한 새 구성원은 새 memberId 로 기록된다', async () => {
    await addCompany(db, code(1), ctx());
    await setLargeHoldingAlert(db, code(1), true, ctx());
    clock.advance(1_000);
    await removeCompany(db, code(1), ctx());
    clock.advance(1_000);
    const again = await addCompany(db, code(1), ctx());
    await setLargeHoldingAlert(db, code(1), true, ctx());
    const rows = await audits();
    expect(rows).toHaveLength(2);
    expect(rows[1]!.detail).toEqual({ memberId: again.memberId, from: false, to: true });
  });
});
