// AC1 (성능): 합성 약 11만 회사에서 200개 쿼리의 p95 < 500 ms (서버 측 searchCompanies 시간)
// 실제 마스터(약 120k행)와 비슷한 분포: 상장 약 3.4% (숫자 6자리 + 영숫자 소수), 이름은 한글 2~8자 + 일부 영문/접미.
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { searchCompanies } from '@/core/master/search';
import { createTestDb, truncateAll } from '../../support/db';

const { db, pool, close } = createTestDb();

const TOTAL = 110_000;
const QUERY_COUNT = 200;
const P95_LIMIT_MS = 500;

// 결정적 난수 (mulberry32)
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SYLLABLES = Array.from(
  '가나다라마바사아자차카타파하경국기남대동명미민부서성소수신안양영오우원유은이인장전정제조지진천태한현호화희금난두리보상선승시연예일재중창치테프환건결공관광권규극도래림만문백봉세송순아엘앤에프비로엠퓨처코스신소재',
);
const SUFFIXES = [
  '',
  '',
  '',
  '',
  '(주)',
  '홀딩스',
  '산업',
  '테크',
  '파마',
  '제약',
  '건설',
  '금융',
  '증권',
  '에너지',
];
const LATIN = ['LG', 'SK', 'KB', 'NH', 'GS', 'CJ', 'HD'];
const ALNUM = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

const names: string[] = [];
const stocks: Array<string | null> = [];
const codes: string[] = [];

beforeAll(async () => {
  await truncateAll(db);
  const rand = rng(20261202);
  const pick = <T>(arr: readonly T[]) => arr[Math.floor(rand() * arr.length)]!;
  const usedStock = new Set<string>();
  for (let i = 0; i < TOTAL; i++) {
    const len = 2 + Math.floor(rand() * 6);
    let name = '';
    for (let k = 0; k < len; k++) name += pick(SYLLABLES);
    if (rand() < 0.08) name = `${pick(LATIN)}${name}`;
    name += pick(SUFFIXES);
    names.push(name);
    codes.push(
      String(1_000_000 + i)
        .slice(-8)
        .padStart(8, '0'),
    );
    let stock: string | null = null;
    if (rand() < 0.034) {
      do {
        stock =
          rand() < 0.02
            ? `${Math.floor(rand() * 9000 + 1000)}${pick(Array.from(ALNUM.slice(10)))}${Math.floor(rand() * 10)}`
            : String(Math.floor(rand() * 900_000 + 100_000));
      } while (usedStock.has(stock));
      usedStock.add(stock);
    }
    stocks.push(stock);
  }
  // 알려진 행 몇 개를 고정 삽입 (정렬/정확 일치 확인용)
  names[0] = '엘앤에프';
  stocks[0] = '066970';
  names[1] = '한진칼';
  stocks[1] = '0001A0';
  names[2] = 'LG화학';
  stocks[2] = '051910';

  for (let off = 0; off < TOTAL; off += 20_000) {
    const end = Math.min(TOTAL, off + 20_000);
    await pool.query(
      `INSERT INTO corp (corp_code, corp_name, stock_code)
       SELECT * FROM unnest($1::text[], $2::text[], $3::text[])`,
      [codes.slice(off, end), names.slice(off, end), stocks.slice(off, end)],
    );
  }
  await db.execute(sql`ANALYZE corp`);
}, 120_000);

afterAll(async () => {
  await truncateAll(db);
  await close();
});

function percentile(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)]!;
}

describe('AC1 검색 성능 (합성 11만 회사)', () => {
  it('마스터 규모가 의도한 대로 준비되었다', async () => {
    const { n, l } = (
      await db.execute(sql`SELECT count(*)::int AS n, count(stock_code)::int AS l FROM corp`)
    ).rows[0] as { n: number; l: number };
    expect(n).toBe(TOTAL);
    expect(l).toBeGreaterThan(2000);
  });

  it(`${QUERY_COUNT}개 쿼리(이름 1~4자, 접두, 종목코드, 특수문자)의 p95 < ${P95_LIMIT_MS} ms`, async () => {
    const rand = rng(7);
    const queries: string[] = [];
    const listed = names.map((n, i) => ({ n, s: stocks[i] })).filter((x) => x.s);
    for (let i = 0; i < QUERY_COUNT; i++) {
      const kind = i % 10;
      const src = names[Math.floor(rand() * names.length)]!;
      if (kind <= 3) {
        // 이름 중간 부분 문자열 2~4자
        const len = 2 + Math.floor(rand() * 3);
        const start = Math.floor(rand() * Math.max(1, src.length - len + 1));
        queries.push(src.slice(start, start + len));
      } else if (kind === 4) {
        queries.push(src.slice(0, 2)); // 접두
      } else if (kind === 5) {
        queries.push(src.slice(0, 1)); // 1자 (인덱스 불가, 최악)
      } else if (kind === 6) {
        queries.push(listed[Math.floor(rand() * listed.length)]!.s!); // 정확한 종목코드
      } else if (kind === 7) {
        queries.push(['0001A0', '0001a0', '066970', '051910'][i % 4]!);
      } else if (kind === 8) {
        queries.push(src); // 전체 이름
      } else {
        queries.push(['%', '_', 'LG', '(주)', '엘앤'][i % 5]!);
      }
    }
    expect(queries).toHaveLength(QUERY_COUNT);

    // 워밍업 (커넥션/플랜 캐시)
    for (const q of ['엘앤', '005930', '가나']) await searchCompanies(db, q);

    const times: number[] = [];
    let maxResults = 0;
    for (const q of queries) {
      const t0 = performance.now();
      const hits = await searchCompanies(db, q);
      times.push(performance.now() - t0);
      maxResults = Math.max(maxResults, hits.length);
      expect(hits.length).toBeLessThanOrEqual(20);
    }
    const sorted = [...times].sort((a, b) => a - b);
    const p50 = percentile(sorted, 0.5);
    const p95 = percentile(sorted, 0.95);
    const max = sorted.at(-1)!;
    console.log(
      `[AC1 perf] rows=${TOTAL} queries=${QUERY_COUNT} p50=${p50.toFixed(1)}ms p95=${p95.toFixed(1)}ms max=${max.toFixed(1)}ms`,
    );
    expect(p95).toBeLessThan(P95_LIMIT_MS);
    expect(maxResults).toBeGreaterThan(0);
  });

  it('대용량에서도 정렬 규칙이 유지된다 (종목코드 정확 일치가 첫 번째, 정확 이름이 접두보다 앞)', async () => {
    const byCode = await searchCompanies(db, '0001a0');
    expect(byCode[0]).toMatchObject({ corpName: '한진칼', stockCode: '0001A0' });
    const byName = await searchCompanies(db, '엘앤에프');
    expect(byName[0]).toMatchObject({ corpName: '엘앤에프', stockCode: '066970' });
  });
});
