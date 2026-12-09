// D1: 검색 쿼리에서 coalesce 를 제거한 뒤에도 인덱스를 쓸 수 있는지 EXPLAIN 으로 확인한다.
// - 3자 이상 이름 검색 → pg_trgm GIN 인덱스(corp_name_trgm_idx)
// - 종목코드 형태 검색 → stock_code 인덱스(corp_stock_code_idx)를 OR 조건에 함께 쓸 수 있음 (BitmapOr)
// - 종목코드 형태가 아닌 검색어에는 stock_code 조건 자체가 붙지 않는다
// 실제 searchCompanies 가 실행하는 SQL 을 drizzle 로거로 가로채 그대로 EXPLAIN 한다 (enable_seqscan=off, enable_indexscan=off).
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { searchCompanies } from '@/core/master/search';
import * as schema from '@/db/schema';
import { corpCodeOf } from '../../support/corp-zip';
import { createTestDb, truncateAll } from '../../support/db';

const { db: plainDb, pool, close } = createTestDb();

interface Captured {
  sql: string;
  params: unknown[];
}
const captured: Captured[] = [];
const db = drizzle({
  client: pool,
  schema,
  logger: { logQuery: (query, params) => captured.push({ sql: query, params }) },
});

beforeAll(async () => {
  await truncateAll(plainDb);
  const N = 30_000;
  const codes: string[] = [];
  const names: string[] = [];
  const stocks: Array<string | null> = [];
  for (let i = 0; i < N; i++) {
    codes.push(corpCodeOf(10_000 + i));
    names.push(
      `합성${String.fromCharCode(0xac00 + (i % 400))}${String.fromCharCode(0xac00 + ((i * 7) % 400))}회사${i}`,
    );
    stocks.push(i % 10 === 0 ? String(100_000 + i) : null);
  }
  names[5] = '엘앤에프';
  stocks[5] = '066970';
  await pool.query(
    `INSERT INTO corp (corp_code, corp_name, stock_code)
     SELECT * FROM unnest($1::text[], $2::text[], $3::text[])`,
    [codes, names, stocks],
  );
  await pool.query('ANALYZE corp');
}, 60_000);

afterAll(async () => {
  await truncateAll(plainDb);
  await close();
});

/** searchCompanies 가 마지막으로 실행한 SELECT 를 EXPLAIN 한다 */
async function explainSearch(
  query: string,
): Promise<{ plan: string; sqlText: string; params: unknown[] }> {
  captured.length = 0;
  await searchCompanies(db, query);
  const last = captured.filter((c) => /from corp c/i.test(c.sql)).at(-1);
  expect(last, '검색 SQL 을 가로채지 못했습니다').toBeDefined();
  const client = await pool.connect();
  try {
    // seqscan 만 끄면 플래너가 corp_pkey 전체 인덱스 스캔을 고를 수 있으므로,
    // 일반 인덱스 스캔도 꺼서 비트맵 인덱스 스캔(GIN/btree 조건 사용)만 남긴다
    await client.query('SET enable_seqscan = off');
    await client.query('SET enable_indexscan = off');
    const res = await client.query(`EXPLAIN ${last!.sql}`, last!.params);
    return {
      plan: res.rows.map((r: Record<string, string>) => r['QUERY PLAN']).join('\n'),
      sqlText: last!.sql,
      params: last!.params,
    };
  } finally {
    await client.query('RESET enable_seqscan');
    await client.query('RESET enable_indexscan');
    client.release();
  }
}

describe('검색 쿼리 계획 (enable_seqscan=off, enable_indexscan=off)', () => {
  it('3자 이상 이름 검색은 corp_name_trgm_idx(GIN)를 사용할 수 있다', async () => {
    const { plan, sqlText } = await explainSearch('합성가');
    expect(plan).toContain('corp_name_trgm_idx');
    // 종목코드 형태가 아니므로 stock_code 조건이 SQL 에 없다
    expect(sqlText).not.toMatch(/c\.stock_code\s*=/);
    expect(plan).not.toContain('corp_stock_code_idx');
  });

  it('종목코드 형태(6자 영숫자) 검색은 이름 인덱스와 stock_code 인덱스를 함께 쓴다 (BitmapOr)', async () => {
    const { plan, params } = await explainSearch('066970');
    expect(plan).toContain('corp_stock_code_idx');
    expect(plan).toContain('corp_name_trgm_idx');
    expect(plan).toMatch(/BitmapOr/);
    // 종목코드 값은 대문자로 바인딩된다
    expect(params).toContain('066970');
  });

  it('소문자 영숫자 코드는 대문자로 바인딩된다', async () => {
    const { params } = await explainSearch('abc12d');
    expect(params).toContain('ABC12D');
  });

  it('coalesce 를 쓰지 않는다 (인덱스 사용을 막던 표현)', async () => {
    for (const q of ['합성가나', '066970']) {
      const { sqlText } = await explainSearch(q);
      expect(sqlText.toLowerCase()).not.toContain('coalesce');
    }
  });
});

describe('종목코드 형태 검색어의 결과 (이름 일치 여부와 무관하게 정확)', () => {
  it('종목코드만 일치하면 그 회사가 나온다', async () => {
    const hits = await searchCompanies(plainDb, '066970');
    expect(hits[0]).toMatchObject({ corpName: '엘앤에프', stockCode: '066970' });
  });

  it('종목코드 형태이지만 어떤 종목코드와도 일치하지 않고 이름에도 없으면 빈 결과', async () => {
    expect(await searchCompanies(plainDb, 'ZZZ999')).toEqual([]);
  });

  it('종목코드 형태가 아니면(5자 숫자) 종목코드 일치는 시도하지 않는다', async () => {
    // 100000 은 stock 이지만 '10000' 은 6자가 아니다 → 이름 부분 일치만 (이름에 '10000' 이 든 회사)
    const hits = await searchCompanies(plainDb, '10000');
    for (const h of hits) expect(h.corpName).toContain('10000');
  });

  it('6자 영숫자이면서 어떤 회사의 이름에도 들어 있으면 두 경로 모두 결과에 반영된다', async () => {
    const hits = await searchCompanies(plainDb, '회사1000');
    expect(hits.length).toBeGreaterThan(0);
    for (const h of hits) expect(h.corpName).toContain('회사1000');
  });
});
