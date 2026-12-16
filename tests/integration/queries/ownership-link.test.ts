// P4-M3 (P4-28, ADR-124): 알림 행·공시 상세의 "지분 현황" 링크 표시 조건 = /ownership/{corpCode} 가 ok 화면을 그리는 조건
// - 회사 상태 12가지에서 getAlerts·getFilingDetail 의 ownershipHref !== null ⇔ buildOwnershipDetailView(...).kind === 'ok'
// - 링크는 읽음·분류·전송·알림 건수를 바꾸지 않는다 (읽기만 한다)
import { sql } from 'drizzle-orm';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildOwnershipDetailView } from '@/lib/ownership-view';
import { getAlerts } from '@/server/queries/alerts';
import { getFilingDetail } from '@/server/queries/filing';
import { getOwnershipDetail, ownershipAvailableSql } from '@/server/queries/ownership';
import { createFakeClock } from '../../support/clock';
import { tableCounts } from '../../support/compare-seed';
import { createTestDb, truncateAll } from '../../support/db';
import { code, seedCorps, seedMember } from '../../support/ingestion';
import { seedHolder, seedMajor, seedPeriod, seedSourceState } from '../../support/ownership-seed';
import { seedAlert } from '../../support/slack';
import { installWebDeps, uninstallWebDeps } from '../../support/web';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-12-17T03:00:00.000Z');
const admin = { includeReadState: true };
const visitor = { includeReadState: false };

beforeEach(async () => {
  clock.set('2026-12-17T03:00:00.000Z');
  await truncateAll(db);
  await installWebDeps({ db, clock });
});
afterEach(() => {
  uninstallWebDeps();
  vi.restoreAllMocks();
});
afterAll(async () => close());

interface Scenario {
  name: string;
  n: number;
  /** 회사(corp) 행이 없는 회사 */
  noCorp?: boolean;
  setup: (corp: string, n: number) => Promise<void>;
  /** 기대: 링크가 있는가 */
  link: boolean;
}

const FUTURE_END = '2027-06-01T00:00:00Z';
const PAST_START = '2026-01-01T00:00:00Z';
const PAST_END = '2026-06-01T00:00:00Z';

const SCENARIOS: Scenario[] = [
  {
    name: '현재 관심 회사, 지분 데이터 없음',
    n: 1,
    setup: async (_c, n) => void (await seedMember(db, { n })),
    link: true,
  },
  {
    name: '현재 관심 회사, 지분 데이터 있음',
    n: 2,
    setup: async (c, n) => {
      await seedMember(db, { n });
      await seedPeriod(db, { corp: c, source: 'hyslr', year: 2025 });
      await seedHolder(db, { corp: c, year: 2025, seq: 0 });
    },
    link: true,
  },
  {
    name: '이전 관심 회사, 지분 데이터 있음 (출처 상태)',
    n: 3,
    setup: async (c, n) => {
      await seedMember(db, { n, from: PAST_START, to: PAST_END });
      await seedSourceState(db, c, 'majorstock', 'ok');
    },
    link: true,
  },
  {
    name: '이전 관심 회사, 지분 데이터 있음 (사업보고서 머리)',
    n: 4,
    setup: async (c, n) => {
      await seedMember(db, { n, from: PAST_START, to: PAST_END });
      await seedPeriod(db, { corp: c, source: 'stock_tot', year: 2024 });
    },
    link: true,
  },
  {
    name: '이전 관심 회사, 지분 데이터 없음',
    n: 5,
    setup: async (_c, n) => void (await seedMember(db, { n, from: PAST_START, to: PAST_END })),
    link: false,
  },
  {
    name: '관심 회사였던 적 없음, 지분 데이터 없음',
    n: 6,
    setup: async () => {},
    link: false,
  },
  {
    name: '회사 목록에 없는 회사 (지분 출처 상태 행이 있어도)',
    n: 7,
    noCorp: true,
    setup: async (c) => {
      await seedSourceState(db, c, 'majorstock', 'ok');
    },
    link: false,
  },
  {
    name: '관심 회사였던 적 없음, 출처 상태 행만 있음 (failed 도 화면이 있다)',
    n: 8,
    setup: async (c) => {
      await seedSourceState(db, c, 'd001_list', 'failed');
    },
    link: true,
  },
  {
    name: '관심 회사였던 적 없음, 사업보고서(11011) 머리만 있음 (failed)',
    n: 9,
    setup: async (c) => {
      await seedPeriod(db, { corp: c, source: 'hyslr', year: 2025, status: 'failed' });
    },
    link: true,
  },
  {
    name: '관심 회사였던 적 없음, 반기 보고서(11012) 머리만 있음 (화면은 11011 만 읽는다)',
    n: 10,
    setup: async (c) => {
      await seedPeriod(db, { corp: c, source: 'hyslr', year: 2025, reprt: '11012' });
    },
    link: false,
  },
  {
    name: '관심 회사였던 적 없음, 대량보유 행만 있음 (출처 상태·머리 없음)',
    n: 11,
    setup: async (c) => {
      await seedMajor(db, { corp: c, rceptNo: '20260310000011', rceptDt: '2026-03-10' });
    },
    link: false,
  },
  {
    name: '종료 시각이 미래인 구성원 (effective_to 가 있으면 화면은 관심 회사로 보지 않는다)',
    n: 12,
    setup: async (_c, n) => void (await seedMember(db, { n, from: PAST_START, to: FUTURE_END })),
    link: false,
  },
];

async function seedAll() {
  const real = SCENARIOS.filter((s) => !s.noCorp).map((s) => s.n);
  await seedCorps(db, Math.max(...real));
  // seedCorps 는 1..N 을 모두 만든다: 회사 목록에 없어야 하는 회사의 행은 지운다
  for (const s of SCENARIOS.filter((x) => x.noCorp)) {
    await db.execute(sql`DELETE FROM corp WHERE corp_code = ${code(s.n)}`);
  }
  const ids = new Map<number, { alertId: number; rceptNo: string }>();
  for (const s of SCENARIOS) {
    await s.setup(code(s.n), s.n);
    ids.set(
      s.n,
      await seedAlert(db, clock, {
        rceptNo: `202612160000${String(s.n).padStart(2, '0')}`,
        corpCode: code(s.n),
        corpName: `회사${s.n}`,
      }),
    );
  }
  return ids;
}

describe('P4-28: 링크 표시 조건은 /ownership/{corpCode} 의 ok 화면 조건과 같다 (회사 상태 12가지)', () => {
  it('getAlerts: ownershipHref !== null ⇔ 화면이 ok, 값은 /ownership/{8자리}', async () => {
    await seedAll();
    const page = await getAlerts({ page: 1, unreadOnly: false }, admin);
    expect(page.items).toHaveLength(SCENARIOS.length);
    for (const s of SCENARIOS) {
      const item = page.items.find((i) => i.corpCode === code(s.n))!;
      const view = buildOwnershipDetailView(await getOwnershipDetail(code(s.n)), {
        isAdmin: false,
      });
      expect(item.ownershipHref !== null, `${s.name} (기대 ${s.link})`).toBe(s.link);
      expect(item.ownershipHref !== null, `${s.name}: 화면 ${view.kind}`).toBe(view.kind === 'ok');
      expect(item.ownershipHref).toBe(s.link ? `/ownership/${code(s.n)}` : null);
    }
  });

  it('getFilingDetail: 같은 조건 (공시 상세)', async () => {
    const ids = await seedAll();
    for (const s of SCENARIOS) {
      const detail = await getFilingDetail(ids.get(s.n)!.rceptNo, admin);
      const view = buildOwnershipDetailView(await getOwnershipDetail(code(s.n)), {
        isAdmin: false,
      });
      expect(detail!.ownershipHref !== null, `${s.name} (기대 ${s.link})`).toBe(s.link);
      expect(detail!.ownershipHref !== null, `${s.name}: 화면 ${view.kind}`).toBe(
        view.kind === 'ok',
      );
      expect(detail!.ownershipHref).toBe(s.link ? `/ownership/${code(s.n)}` : null);
    }
  });

  it('방문자·관리자 모두 같다 (읽음 상태만 다르다)', async () => {
    const ids = await seedAll();
    const a = await getAlerts({ page: 1, unreadOnly: false }, admin);
    const v = await getAlerts({ page: 1, unreadOnly: false }, visitor);
    expect(v.items.map((i) => [i.id, i.ownershipHref])).toEqual(
      a.items.map((i) => [i.id, i.ownershipHref]),
    );
    for (const s of SCENARIOS) {
      const dv = await getFilingDetail(ids.get(s.n)!.rceptNo, visitor);
      const da = await getFilingDetail(ids.get(s.n)!.rceptNo, admin);
      expect(dv!.ownershipHref).toBe(da!.ownershipHref);
    }
  });

  it('링크 값은 항상 /ownership/ + 8자리 숫자뿐이다 (DB 값에서 만든 경로가 안전하다)', async () => {
    await seedAll();
    const page = await getAlerts({ page: 1, unreadOnly: false }, admin);
    for (const i of page.items) {
      if (i.ownershipHref !== null) expect(i.ownershipHref).toMatch(/^\/ownership\/[0-9]{8}$/);
    }
  });

  it('상태가 바뀌면 링크도 바뀐다: 지분 데이터가 생기면 나타나고 구성원이 종료되면(데이터 없음) 사라진다', async () => {
    await seedCorps(db, 2);
    const a = await seedAlert(db, clock, { corpCode: code(1), rceptNo: '20260302000001' });
    expect((await getFilingDetail(a.rceptNo, admin))!.ownershipHref).toBeNull();
    await seedSourceState(db, code(1), 'majorstock', 'no_data');
    expect((await getFilingDetail(a.rceptNo, admin))!.ownershipHref).toBe(`/ownership/${code(1)}`);
    await db.execute(sql`DELETE FROM own_source_state WHERE corp_code = ${code(1)}`);
    expect((await getFilingDetail(a.rceptNo, admin))!.ownershipHref).toBeNull();
  });
});

describe('P4-28: ownershipAvailableSql 두 형태 (corp 존재 식을 넘기는 형태 / 기본 EXISTS 형태)', () => {
  /** filing 마다 두 형태의 불리언을 계산한다. corp 행이 없는 공시도 포함한다 (filing 에는 corp FK 가 없다) */
  async function evaluate(): Promise<
    Array<{ corp: string; joined: boolean | null; dflt: boolean | null }>
  > {
    const res = await db.execute(sql`
      SELECT f.corp_code AS corp,
             ${ownershipAvailableSql(sql`f.corp_code`, sql`c.corp_code IS NOT NULL`)} AS joined,
             ${ownershipAvailableSql(sql`f.corp_code`)} AS dflt
      FROM filing f LEFT JOIN corp c ON c.corp_code = f.corp_code
    `);
    return (res.rows as Array<Record<string, unknown>>).map((r) => ({
      corp: String(r.corp).trim(),
      joined: r.joined as boolean | null,
      dflt: r.dflt as boolean | null,
    }));
  }

  it('모든 회사 상태에서 두 형태의 결과가 같고 화면 ok 조건과 같다 (corp 에 없는 회사 포함)', async () => {
    await seedAll();
    const rows = await evaluate();
    expect(rows).toHaveLength(SCENARIOS.length);
    // corp 에 없는 회사가 실제로 포함돼 있다
    const noCorp = SCENARIOS.filter((s) => s.noCorp);
    expect(noCorp.length).toBeGreaterThan(0);
    for (const s of SCENARIOS) {
      const r = rows.find((x) => x.corp === code(s.n))!;
      expect(r.joined, `${s.name}: 조인 형태`).toBe(s.link);
      expect(r.dflt, `${s.name}: 기본 형태`).toBe(s.link);
      expect(r.joined, `${s.name}: 두 형태 동일`).toBe(r.dflt);
    }
  });

  it('corp 행이 없는 회사는 지분 데이터·관심 회사 여부와 상관없이 두 형태 모두 false 다', async () => {
    await seedAll();
    const n = SCENARIOS.find((s) => s.noCorp)!.n;
    // 출처 상태 행이 있어도 corp 가 없으면 false (corp 검사가 빠지면 true 가 된다)
    const cntRows = (
      await db.execute(
        sql`SELECT count(*)::int AS cnt FROM own_source_state WHERE corp_code = ${code(n)}`,
      )
    ).rows as Array<{ cnt: number }>;
    expect(cntRows[0]?.cnt ?? 0).toBeGreaterThan(0);
    const r = (await evaluate()).find((x) => x.corp === code(n))!;
    expect(r.joined).toBe(false);
    expect(r.dflt).toBe(false);
  });

  it('알림 목록·공시 상세 질의는 corp 를 EXISTS 로 다시 찾지 않고 조인한 행을 쓴다 (정적 확인)', () => {
    for (const f of ['src/server/queries/alerts.ts', 'src/server/queries/filing.ts']) {
      const src = readFileSync(join(process.cwd(), f), 'utf8');
      expect(src, f).toContain('c.corp_code IS NOT NULL');
      expect(src, f).not.toMatch(/FROM\s+corp\s+oc/);
    }
  });
});

describe('P4-28: 링크는 읽음·알림·전송을 바꾸지 않는다', () => {
  it('목록·상세 읽기 전후로 모든 테이블 행 수와 알림 read_at 이 같다', async () => {
    const ids = await seedAll();
    const alertId = ids.get(1)!.alertId;
    const before = await tableCounts(db);
    const readBefore = (await db.execute(sql`SELECT id, read_at FROM alert ORDER BY id`)).rows;
    await getAlerts({ page: 1, unreadOnly: false }, admin);
    await getFilingDetail(ids.get(1)!.rceptNo, admin);
    await getAlerts({ page: 1, unreadOnly: true }, admin);
    const after = await tableCounts(db);
    expect(after).toEqual(before);
    expect((await db.execute(sql`SELECT id, read_at FROM alert ORDER BY id`)).rows).toEqual(
      readBefore,
    );
    // 링크가 있는 알림도 그대로 안 읽음이다
    const page = await getAlerts({ page: 1, unreadOnly: false }, admin);
    const item = page.items.find((i) => i.id === alertId)!;
    expect(item.ownershipHref).not.toBeNull();
    expect(item.readAt).toBeNull();
    expect(page.unreadCount).toBe(SCENARIOS.length);
  });

  it('읽기만 한다: fetch 호출이 없다', async () => {
    const ids = await seedAll();
    const spy = vi.spyOn(globalThis, 'fetch');
    await getAlerts({ page: 1, unreadOnly: false }, admin);
    await getFilingDetail(ids.get(2)!.rceptNo, visitor);
    expect(spy).not.toHaveBeenCalled();
  });
});
