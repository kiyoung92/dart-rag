// P3-M2 (P3-11/17, 일관성, ADR-047): getCompare 읽기 모델
// 연도 창(최신 5, 최신 순)·적재 중 플래그, 알 수 없는/데이터 없는 회사, 전년 포함(증감률), 읽는 계정 키·보고서 코드 제한,
// 출처 종류(저장된 공시 vs DART), 2^53 초과 정확성·NULL 금액, 관심 회사 빠른 선택, failures 미선택, REPEATABLE READ 읽기 전용 스냅숏
import { PgDialect } from 'drizzle-orm/pg-core';
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DbOrTx } from '@/db/client';
import { COMPARE_ACCOUNT_KEYS, buildCompareTable } from '@/lib/compare-metrics';
import { parseCompareQuery } from '@/lib/compare-query';
import { getCompare } from '@/server/queries/compare';
import { createFakeClock } from '../../support/clock';
import {
  rceptOf,
  seedCompany,
  seedFin,
  seedFinPeriod,
  seedStoredFiling,
  seedWatch,
} from '../../support/compare-seed';
import { createTestDb, truncateAll } from '../../support/db';
import { installWebDeps, uninstallWebDeps } from '../../support/web';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-12-15T03:00:00.000Z');
const dialect = new PgDialect();

beforeEach(async () => {
  clock.set('2026-12-15T03:00:00.000Z');
  await truncateAll(db);
  await installWebDeps({ db, clock });
});
afterEach(() => {
  uninstallWebDeps();
  vi.restoreAllMocks();
});
afterAll(async () => close());

const q = (a: string | null, b: string | null = null) => ({ a, b });

describe('빈 상태', () => {
  it('적재 기간이 없으면 years 빈 배열, 회사·사실 없음', async () => {
    const d = await getCompare(q(null));
    expect(d).toEqual({
      years: [],
      loading: false,
      companies: [],
      periods: [],
      values: [],
      quickPicks: [],
    });
  });

  it('연도가 없어도 형식이 맞는 회사를 읽는다 (사실은 비어 있다)', async () => {
    const a = await seedCompany(db, 1);
    await seedFin(db, { corp: a, year: 2025, values: { revenue: 1n } });
    const d = await getCompare(q(a));
    expect(d.years).toEqual([]);
    expect(d.companies).toHaveLength(1);
    expect(d.companies[0]).toMatchObject({ corpCode: a, hasData: true });
    expect(d.values).toEqual([]);
  });
});

describe('연도 창과 적재 중 플래그', () => {
  it('사업보고서(11011) 기간의 최신 5개를 최신 순으로, 모두 완료면 loading=false', async () => {
    for (const y of [2019, 2020, 2021, 2022, 2023, 2024, 2025]) await seedFinPeriod(db, y);
    const d = await getCompare(q(null));
    expect(d.years).toEqual([2025, 2024, 2023, 2022, 2021]);
    expect(d.loading).toBe(false);
  });

  it('창 안의 연도 하나라도 완료가 아니면 loading=true', async () => {
    for (const y of [2021, 2022, 2023, 2024]) await seedFinPeriod(db, y);
    await seedFinPeriod(db, 2025, { status: 'running' });
    expect((await getCompare(q(null))).loading).toBe(true);
  });

  it('paused 상태도 완료가 아니므로 loading=true', async () => {
    await seedFinPeriod(db, 2025, { status: 'paused', stopReason: 'soft_cap' });
    expect((await getCompare(q(null))).loading).toBe(true);
  });

  it('창 밖의 오래된 연도가 미완료여도 loading 에 영향이 없다', async () => {
    await seedFinPeriod(db, 2018, { status: 'running' });
    for (const y of [2021, 2022, 2023, 2024, 2025]) await seedFinPeriod(db, y);
    const d = await getCompare(q(null));
    expect(d.years).toEqual([2025, 2024, 2023, 2022, 2021]);
    expect(d.loading).toBe(false);
  });

  it('사업보고서가 아닌 기간(11012)은 연도 창에 들어가지 않는다', async () => {
    await seedFinPeriod(db, 2025);
    await seedFinPeriod(db, 2026, { reprtCode: '11012' });
    expect((await getCompare(q(null))).years).toEqual([2025]);
  });
});

describe('회사: 알 수 없음·데이터 없음', () => {
  it('데이터가 있는 회사는 hasData=true, 마스터에는 있으나 재무가 없으면 false, 없는 코드는 결과에서 빠진다', async () => {
    const a = await seedCompany(db, 1, { corpName: '가나다', stockCode: '005930', corpCls: 'Y' });
    const b = await seedCompany(db, 2, { corpName: '라마바', stockCode: null, corpCls: null });
    await seedFinPeriod(db, 2025);
    await seedFin(db, { corp: a, year: 2025, values: { revenue: 100n } });
    const d = await getCompare(q(a, b));
    expect(d.companies.map((c) => c.corpCode).sort()).toEqual([a, b]);
    expect(d.companies.find((c) => c.corpCode === a)).toEqual({
      corpCode: a,
      corpName: '가나다',
      stockCode: '005930',
      corpCls: 'Y',
      hasData: true,
    });
    expect(d.companies.find((c) => c.corpCode === b)).toEqual({
      corpCode: b,
      corpName: '라마바',
      stockCode: null,
      corpCls: null,
      hasData: false,
    });

    const unknown = await getCompare(q(a, '99999999'));
    expect(unknown.companies.map((c) => c.corpCode)).toEqual([a]);
  });

  it('데이터 없는 회사의 사실은 읽지 않는다 (사실은 hasData 회사만)', async () => {
    const a = await seedCompany(db, 1);
    const b = await seedCompany(db, 2);
    await seedFinPeriod(db, 2025);
    await seedFin(db, { corp: a, year: 2025, values: { revenue: 100n } });
    const d = await getCompare(q(b));
    expect(d.values).toEqual([]);
    expect(d.periods).toEqual([]);
  });

  it('11011 이 아닌 보고서(11012)만 있으면 hasData=false', async () => {
    const a = await seedCompany(db, 1);
    await seedFinPeriod(db, 2025);
    await seedFin(db, { corp: a, year: 2025, reprt: '11012', values: { revenue: 100n } });
    const d = await getCompare(q(a));
    expect(d.companies[0]).toMatchObject({ hasData: false });
    expect(d.values).toEqual([]);
  });

  it('형식이 아닌 코드는 DB 에 질의하지 않고 건너뛴다 (오류 없음)', async () => {
    const a = await seedCompany(db, 1);
    await seedFinPeriod(db, 2025);
    const d = await getCompare({ a: 'abc', b: a } as never);
    expect(d.companies.map((c) => c.corpCode)).toEqual([a]);
    const none = await getCompare({ a: "'; DROP TABLE corp;--", b: null } as never);
    expect(none.companies).toEqual([]);
    // corp 테이블이 남아 있다
    const left = await db.execute(sql`SELECT count(*)::int AS n FROM corp`);
    expect((left.rows[0] as { n: number }).n).toBe(1);
  });

  it('a 와 b 가 같은 코드여도 회사는 한 번만 나온다', async () => {
    const a = await seedCompany(db, 1);
    const d = await getCompare(q(a, a));
    expect(d.companies).toHaveLength(1);
  });
});

describe('사실 범위: 연도 창 + 전년, 보고서 코드, 계정 키', () => {
  it('연도 창의 가장 오래된 해의 전년까지 읽고 그보다 오래된 해와 미래 해는 읽지 않는다', async () => {
    const a = await seedCompany(db, 1);
    for (const y of [2023, 2024, 2025]) await seedFinPeriod(db, y);
    for (const y of [2020, 2021, 2022, 2023, 2024, 2025, 2026]) {
      await seedFin(db, { corp: a, year: y, values: { revenue: BigInt(y) } });
    }
    const d = await getCompare(q(a));
    const years = [...new Set(d.values.map((v) => v.bsnsYear))].sort();
    expect(years).toEqual([2022, 2023, 2024, 2025]);
    expect(d.periods.map((p) => p.bsnsYear).sort()).toEqual([2022, 2023, 2024, 2025]);
  });

  it('사업보고서(11011) 사실만 읽는다', async () => {
    const a = await seedCompany(db, 1);
    await seedFinPeriod(db, 2025);
    await seedFin(db, { corp: a, year: 2025, values: { revenue: 100n } });
    await seedFin(db, { corp: a, year: 2025, reprt: '11012', values: { revenue: 999n } });
    await seedFin(db, { corp: a, year: 2025, reprt: '11013', values: { revenue: 998n } });
    const d = await getCompare(q(a));
    expect(d.values).toHaveLength(1);
    expect(d.values[0]).toMatchObject({ accountKey: 'revenue', amount: '100' });
  });

  it('비교에 쓰는 13개 계정 키만 읽는다 (net_income_secondary 등은 제외)', async () => {
    const a = await seedCompany(db, 1);
    await seedFinPeriod(db, 2025);
    const all: Record<string, bigint> = {};
    for (const k of COMPARE_ACCOUNT_KEYS) all[k] = 1n;
    all['net_income_secondary'] = 2n;
    all['gross_profit'] = 3n;
    await seedFin(db, { corp: a, year: 2025, values: all });
    const d = await getCompare(q(a));
    expect(d.values.map((v) => v.accountKey).sort()).toEqual([...COMPARE_ACCOUNT_KEYS].sort());
  });

  it('CFS 와 OFS 사실을 모두 돌려준다 (회사·연도·기준마다 공시 정보 1개)', async () => {
    const a = await seedCompany(db, 1);
    await seedFinPeriod(db, 2025);
    await seedFin(db, { corp: a, year: 2025, fs: 'CFS', values: { revenue: 10n, net_income: 1n } });
    await seedFin(db, { corp: a, year: 2025, fs: 'OFS', values: { revenue: 7n, net_income: 1n } });
    const d = await getCompare(q(a));
    expect(d.periods).toHaveLength(2);
    expect(d.periods.map((p) => p.fsDiv).sort()).toEqual(['CFS', 'OFS']);
    expect(d.values).toHaveLength(4);
  });

  it('통화·결산일·계정명·접수번호를 그대로 담는다', async () => {
    const a = await seedCompany(db, 1);
    await seedFinPeriod(db, 2025);
    await seedFin(db, {
      corp: a,
      year: 2025,
      currency: 'USD',
      periodEnd: '2025-03-31',
      rceptNo: '20260301000777',
      values: { operating_income_loss: 5n },
      names: { operating_income_loss: '영업이익(손실)' },
    });
    const d = await getCompare(q(a));
    expect(d.periods[0]).toMatchObject({
      corpCode: a,
      bsnsYear: 2025,
      fsDiv: 'CFS',
      currency: 'USD',
      periodEnd: '2025-03-31',
      rceptNo: '20260301000777',
    });
    expect(d.values[0]).toMatchObject({
      accountKey: 'operating_income_loss',
      accountNm: '영업이익(손실)',
    });
  });

  it('결산일을 해석하지 못한 행은 periodEnd=null', async () => {
    const a = await seedCompany(db, 1);
    await seedFinPeriod(db, 2025);
    await seedFin(db, { corp: a, year: 2025, periodEnd: null, values: { revenue: 1n } });
    expect((await getCompare(q(a))).periods[0]!.periodEnd).toBeNull();
  });
});

describe('금액 정확성', () => {
  it('2^53 을 넘는 금액은 정확한 십진 문자열이다 (Number 변환 없음)', async () => {
    const a = await seedCompany(db, 1);
    await seedFinPeriod(db, 2025);
    await seedFin(db, {
      corp: a,
      year: 2025,
      values: {
        total_assets: 122_129_876_850_000_000n,
        revenue: 9_007_199_254_740_993n,
        net_income: -9_007_199_254_740_993n,
      },
    });
    const d = await getCompare(q(a));
    const by = Object.fromEntries(d.values.map((v) => [v.accountKey, v.amount]));
    expect(by).toEqual({
      total_assets: '122129876850000000',
      revenue: '9007199254740993',
      net_income: '-9007199254740993',
    });
    for (const v of d.values) expect(typeof v.amount).toBe('string');
  });

  it("'-' 로 적재된 NULL 금액은 null, 0 은 '0' 이다", async () => {
    const a = await seedCompany(db, 1);
    await seedFinPeriod(db, 2025);
    await seedFin(db, { corp: a, year: 2025, values: { revenue: null, net_income: 0n } });
    const d = await getCompare(q(a));
    const by = Object.fromEntries(d.values.map((v) => [v.accountKey, v.amount]));
    expect(by).toEqual({ revenue: null, net_income: '0' });
  });

  it('읽기 → 엔진까지 이어서 2^53 초과 값이 원 단위로 정확히 표시된다', async () => {
    const a = await seedCompany(db, 1);
    await seedFinPeriod(db, 2025);
    await seedFin(db, {
      corp: a,
      year: 2025,
      values: { total_assets: 122_129_876_850_000_000n },
    });
    const { query, problems } = parseCompareQuery(new URLSearchParams(`a=${a}&unit=won`));
    const view = buildCompareTable(await getCompare(query), query, problems);
    const row = view.rows.find((r) => r.key === 'total_assets')!;
    expect(row.cells[0]).toMatchObject({ kind: 'value', text: '122,129,876,850,000,000' });
  });
});

describe('출처 (P3-17)', () => {
  it('저장된 공시(filing)는 /filings/{rceptNo}, 그 밖은 DART 뷰어 URL', async () => {
    const a = await seedCompany(db, 1);
    await seedFinPeriod(db, 2025);
    await seedFinPeriod(db, 2024);
    const stored = rceptOf(a, 2025);
    await seedFin(db, { corp: a, year: 2025, values: { revenue: 1n } });
    await seedFin(db, { corp: a, year: 2024, values: { revenue: 1n } });
    await seedStoredFiling(db, stored, a);
    const d = await getCompare(q(a));
    const p25 = d.periods.find((p) => p.bsnsYear === 2025)!;
    const p24 = d.periods.find((p) => p.bsnsYear === 2024)!;
    expect(p25).toMatchObject({ sourceKind: 'filing', sourceHref: `/filings/${stored}` });
    expect(p24.sourceKind).toBe('dart');
    expect(p24.sourceHref).toBe(
      `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${encodeURIComponent(rceptOf(a, 2024))}`,
    );
  });

  it('filing 과의 LEFT JOIN 이 사실 행을 중복시키지 않는다', async () => {
    const a = await seedCompany(db, 1);
    await seedFinPeriod(db, 2025);
    const stored = await seedFin(db, {
      corp: a,
      year: 2025,
      values: { revenue: 1n, net_income: 2n },
    });
    await seedStoredFiling(db, stored, a);
    const d = await getCompare(q(a));
    expect(d.values).toHaveLength(2);
    expect(d.periods).toHaveLength(1);
  });
});

describe('빠른 선택 (관심 회사)', () => {
  it('재무 데이터가 있는 현재 관심 회사만, 이름 순 (종료된 관심·데이터 없는 관심 제외)', async () => {
    const c1 = await seedCompany(db, 1, { corpName: '다다' });
    const c2 = await seedCompany(db, 2, { corpName: '가가' });
    const c3 = await seedCompany(db, 3, { corpName: '나나' }); // 관심이지만 데이터 없음
    const c4 = await seedCompany(db, 4, { corpName: '라라' }); // 이전 관심(종료)
    const c5 = await seedCompany(db, 5, { corpName: '마마' }); // 관심 아님
    for (const c of [c1, c2, c5, c4]) {
      await seedFin(db, { corp: c, year: 2025, values: { revenue: 1n } });
    }
    await seedWatch(db, c1);
    await seedWatch(db, c2);
    await seedWatch(db, c3);
    await seedWatch(db, c4, { ended: true });
    const d = await getCompare(q(null));
    expect(d.quickPicks).toEqual([
      { corpCode: c2, corpName: '가가' },
      { corpCode: c1, corpName: '다다' },
    ]);
  });

  it('같은 회사를 종료 후 다시 추가해도 한 번만 나온다', async () => {
    const c1 = await seedCompany(db, 1);
    await seedFin(db, { corp: c1, year: 2025, values: { revenue: 1n } });
    await seedWatch(db, c1, { ended: true });
    await seedWatch(db, c1);
    expect((await getCompare(q(null))).quickPicks).toHaveLength(1);
  });
});

describe('ADR-047: 관리자 진단(failures)은 읽지 않는다', () => {
  /** db 의 execute 를 감싸 실행된 SQL 텍스트를 기록한다 */
  function recording(): { wrapped: DbOrTx; texts: string[] } {
    const texts: string[] = [];
    const wrapped = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === 'execute') {
          return (query: SQL) => {
            texts.push(dialect.sqlToQuery(query).sql);
            return target.execute(query);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as DbOrTx;
    return { wrapped, texts };
  }

  it('연도 질의는 bsns_year, status 만 선택하고 어떤 문장도 failures 를 참조하지 않는다', async () => {
    const a = await seedCompany(db, 1);
    await seedFinPeriod(db, 2025, {
      status: 'paused',
      failures: [
        {
          first: '00000001',
          last: '00000009',
          size: 9,
          errorClass: 'invalid_response',
          dartStatus: null,
          at: '2026-12-14T03:10:00.000Z',
        },
      ],
      batchesFailed: 1,
    });
    await seedFin(db, { corp: a, year: 2025, values: { revenue: 1n } });
    await seedWatch(db, a);
    const { wrapped, texts } = recording();
    const d = await getCompare(q(a), wrapped);
    expect(texts.length).toBeGreaterThanOrEqual(4);
    expect(texts.join('\n')).not.toMatch(/failures|batches_failed|stop_reason/i);
    const yearsSql = texts.find((t) => t.includes('fin_load_period'))!;
    expect(yearsSql).toMatch(/SELECT\s+bsns_year,\s*status\s+FROM\s+fin_load_period/i);
    // DTO 에도 진단 필드가 없다
    expect(JSON.stringify(d)).not.toMatch(/failures|errorClass|dartStatus|batchesFailed/);
    expect(Object.keys(d).sort()).toEqual(
      ['companies', 'loading', 'periods', 'quickPicks', 'values', 'years'].sort(),
    );
  });

  it('모든 SQL 이 SELECT 이다 (쓰기 문장 없음, P3-14)', async () => {
    const a = await seedCompany(db, 1);
    await seedFinPeriod(db, 2025);
    await seedFin(db, { corp: a, year: 2025, values: { revenue: 1n } });
    const { wrapped, texts } = recording();
    await getCompare(q(a, '99999999'), wrapped);
    expect(texts.length).toBeGreaterThanOrEqual(4);
    for (const t of texts) expect(t.trim()).toMatch(/^SELECT\b/i);
  });
});

describe('일관성: 한 스냅숏(REPEATABLE READ, 읽기 전용)', () => {
  it('db 를 넘기지 않으면 repeatable read + read only 트랜잭션에서 실행한다', async () => {
    const a = await seedCompany(db, 1);
    await seedFinPeriod(db, 2025);
    await seedFin(db, { corp: a, year: 2025, values: { revenue: 1n } });
    const real = db.transaction.bind(db);
    const seen: Array<{ isolation: string; readOnly: string; config: unknown }> = [];
    vi.spyOn(db, 'transaction').mockImplementation(((
      cb: (tx: DbOrTx) => Promise<unknown>,
      config: unknown,
    ) =>
      real(async (tx) => {
        const iso = await tx.execute(sql`SHOW transaction_isolation`);
        const ro = await tx.execute(sql`SHOW transaction_read_only`);
        seen.push({
          isolation: String((iso.rows[0] as Record<string, unknown>).transaction_isolation),
          readOnly: String((ro.rows[0] as Record<string, unknown>).transaction_read_only),
          config,
        });
        return cb(tx as never);
      }, config as never)) as never);
    const d = await getCompare(q(a));
    expect(d.values).toHaveLength(1);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ isolation: 'repeatable read', readOnly: 'on' });
    expect(seen[0]!.config).toEqual({ isolationLevel: 'repeatable read', accessMode: 'read only' });
  });

  it('읽는 도중 다른 연결이 값을 바꾸거나 연도를 추가해도 같은 스냅숏을 읽는다', async () => {
    const a = await seedCompany(db, 1);
    await seedFinPeriod(db, 2024);
    await seedFinPeriod(db, 2025);
    await seedFin(db, { corp: a, year: 2025, values: { revenue: 100n } });
    const real = db.transaction.bind(db);
    let interfered = false;
    vi.spyOn(db, 'transaction').mockImplementation(((
      cb: (tx: DbOrTx) => Promise<unknown>,
      config: unknown,
    ) =>
      real(async (tx) => {
        // 첫 문장(연도)이 스냅숏을 고정한다. 그 직후 다른 연결(풀)이 커밋한다
        const first = tx.execute.bind(tx);
        let n = 0;
        const proxy = new Proxy(tx, {
          get(target, prop, receiver) {
            if (prop !== 'execute') return Reflect.get(target, prop, receiver);
            return async (query: SQL) => {
              const res = await first(query);
              n += 1;
              if (n === 1) {
                await seedFinPeriod(db, 2026);
                await db.execute(
                  sql`UPDATE fin_key_account SET thstrm_amount = 999 WHERE account_key = 'revenue'`,
                );
                await seedFin(db, { corp: a, year: 2024, values: { revenue: 5n } });
                interfered = true;
              }
              return res;
            };
          },
        });
        return cb(proxy as never);
      }, config as never)) as never);
    const d = await getCompare(q(a));
    expect(interfered).toBe(true);
    // 스냅숏 이전 상태: 연도 2025·2024, 2025 매출 100, 2024 값 없음
    expect(d.years).toEqual([2025, 2024]);
    expect(d.values).toHaveLength(1);
    expect(d.values[0]).toMatchObject({ bsnsYear: 2025, amount: '100' });
    // 반면 새 읽기는 변경된 값을 본다 (간섭이 실제로 커밋되었다)
    vi.restoreAllMocks();
    const after = await getCompare(q(a));
    expect(after.years).toEqual([2026, 2025, 2024]);
    expect(after.values.find((v) => v.bsnsYear === 2025)!.amount).toBe('999');
  });

  it('주입한 db(호출자 트랜잭션)를 쓰면 새 트랜잭션을 열지 않는다', async () => {
    const a = await seedCompany(db, 1);
    await seedFinPeriod(db, 2025);
    await seedFin(db, { corp: a, year: 2025, values: { revenue: 1n } });
    const spy = vi.spyOn(db, 'transaction');
    const d = await getCompare(q(a), db);
    expect(d.values).toHaveLength(1);
    expect(spy).not.toHaveBeenCalled();
  });
});
