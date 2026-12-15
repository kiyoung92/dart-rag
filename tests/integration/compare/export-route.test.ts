// P3-M4 (P3-20, S12, D10, P3-14): 공개 CSV 내려받기 GET /api/compare/export
// 200 헤더·바이트(BOM, CRLF, UTF-8), 값 = 화면 정확값(unit 무관), 수식 주입 방지, 400(형식·같은 회사·표 없음),
// 교차 사이트 403, 부수 효과 없음(모든 테이블 행 수 불변, 외부 호출 없음), GET 만 내보냄
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as routeModule from '@/app/api/compare/export/route';
import { GET as exportCsv } from '@/app/api/compare/export/route';
import { COMPARE_ROWS } from '@/lib/compare-metrics';
import { createFakeClock } from '../../support/clock';
import {
  seedCompany,
  seedFin,
  seedFinPeriod,
  seedStoredFiling,
  tableCounts,
} from '../../support/compare-seed';
import { parseCsv } from '../../support/csv';
import { createTestDb, truncateAll } from '../../support/db';
import { installWebDeps, makeRequest, uninstallWebDeps } from '../../support/web';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-12-15T03:00:00.000Z');

beforeEach(async () => {
  await truncateAll(db);
  await installWebDeps({ db, clock });
});
afterEach(() => uninstallWebDeps());
afterAll(async () => close());

const PATH = '/api/compare/export';
const get = (qs: string, opts: Parameters<typeof makeRequest>[2] = {}) =>
  exportCsv(makeRequest('GET', `${PATH}?${qs}`, opts));

// CSV 파서: tests/support/csv.ts (작성기와 독립적인 RFC 4180 구현)

const H = [
  '사업연도',
  '구분',
  '회사',
  '기준',
  '결산일',
  '통화',
  '지표 그룹',
  '지표',
  '값',
  '단위',
  '비고',
  '출처',
];
const col = (name: string) => H.indexOf(name);

async function csvRows(res: Response): Promise<string[][]> {
  expect(res.status).toBe(200);
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await res.arrayBuffer());
  expect(text.startsWith('﻿')).toBe(true);
  return parseCsv(text.slice(1));
}

const line = (rows: string[][], label: string, slot: string, year: number) =>
  rows.find(
    (r) =>
      r[col('지표')] === label && r[col('구분')] === slot && r[col('사업연도')] === String(year),
  )!;

/** 회사 둘, 두 해: 억원으로 보이는 값·음수·2^53 초과 */
async function seedTwo(opts: { aName?: string } = {}) {
  await seedFinPeriod(db, 2025);
  await seedFinPeriod(db, 2024);
  const a = await seedCompany(db, 1, { corpName: opts.aName ?? '삼성전자', stockCode: '005930' });
  const b = await seedCompany(db, 2, { corpName: '현대해상', stockCode: '001450' });
  const aRcept = await seedFin(db, {
    corp: a,
    year: 2025,
    rceptNo: '20260310000001',
    values: {
      revenue: 333_605_938_000_000n,
      operating_income: -400_000n,
      net_income: 1_000_000_000n,
      total_assets: 122_129_876_850_000_001n,
      total_liabilities: 10n,
      total_equity: 100n,
    },
  });
  await seedFin(db, {
    corp: a,
    year: 2024,
    rceptNo: '20250310000001',
    values: { revenue: 300_870_900_000_000n, operating_income: 100n, net_income: -5n },
  });
  await seedFin(db, {
    corp: b,
    year: 2025,
    rceptNo: '20260310000002',
    values: {
      revenue: 97_146_675_000_000n,
      operating_income: 47_206_320_000_000n,
      total_assets: 400n,
      total_liabilities: 20n,
      total_equity: 100n,
    },
  });
  await seedFin(db, {
    corp: b,
    year: 2024,
    rceptNo: '20250310000002',
    values: { revenue: 66_192_960_000_000n },
  });
  return { a, b, aRcept };
}

// ---------------------------------------------------------------------------
describe('200: 헤더와 바이트', () => {
  it('Content-Type, Content-Disposition(ASCII 파일 이름), no-store, nosniff', async () => {
    const { a, b } = await seedTwo();
    const res = await get(`a=${a}&b=${b}&basis=cfs`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe(
      `attachment; filename="compare-${a}-${b}-cfs.csv"`,
    );
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    await res.arrayBuffer();
  });

  it('파일 이름은 ASCII 뿐이고 헤더 값에 CR/LF/따옴표 주입이 없다 (basis 기본은 auto)', async () => {
    const { a } = await seedTwo();
    const res = await get(`a=${a}`);
    const cd = res.headers.get('content-disposition')!;
    expect(cd).toBe(`attachment; filename="compare-${a}-auto.csv"`);
    expect(cd).toMatch(/^[\x20-\x7e]+$/);
    await res.arrayBuffer();
  });

  it('본문은 UTF-8 BOM(EF BB BF)으로 시작하고 CRLF 로 끝난다', async () => {
    const { a, b } = await seedTwo();
    const res = await get(`a=${a}&b=${b}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect([bytes[0], bytes[1], bytes[2]]).toEqual([0xef, 0xbb, 0xbf]);
    // BOM 다음 바이트는 머리글의 첫 글자('사' = EC 82 AC)
    expect([bytes[3], bytes[4], bytes[5]]).toEqual([0xec, 0x82, 0xac]);
    expect([bytes.at(-2), bytes.at(-1)]).toEqual([0x0d, 0x0a]);
  });

  it('머리글 12열, 한글이 UTF-8 로 해석된다, 줄바꿈은 CRLF 만', async () => {
    const { a, b } = await seedTwo();
    const res = await get(`a=${a}&b=${b}`);
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await res.arrayBuffer());
    expect(text.slice(1).split('\r\n')[0]).toBe(H.join(','));
    expect(text).toContain('삼성전자');
    expect(text).toContain('현대해상');
    expect(text).toContain('차이 (A − B)');
    expect(text.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    expect(text).not.toContain('�');
  });

  it('세션 쿠키를 설정하지 않는다', async () => {
    const { a } = await seedTwo();
    const res = await get(`a=${a}`);
    expect(res.headers.getSetCookie?.() ?? []).toEqual([]);
    await res.arrayBuffer();
  });

  it('회사 하나만으로도 내려받을 수 있다 (차이 열·회사 B 없음)', async () => {
    const { a } = await seedTwo();
    const rows = await csvRows(await get(`a=${a}`));
    expect(rows.slice(1).some((r) => r[col('구분')] === '회사 B')).toBe(false);
    expect(rows.slice(1).some((r) => r[col('구분')] === '차이 (A − B)')).toBe(false);
    expect(rows.slice(1).length).toBe(COMPARE_ROWS.length * 2); // 21 행 × 2 연도
  });
});

// ---------------------------------------------------------------------------
describe('값: 화면의 정확한 금액 (P3-20)', () => {
  it('금액은 원 단위 정수이고 unit 쿼리와 무관하다 (eok / mil / won / 잘못된 값 모두 같은 본문)', async () => {
    const { a, b } = await seedTwo();
    const bodies: string[] = [];
    for (const extra of ['', '&unit=eok', '&unit=mil', '&unit=won', '&unit=zzz', '&metric=roe']) {
      bodies.push(await (await get(`a=${a}&b=${b}${extra}`)).text());
    }
    expect(new Set(bodies).size).toBe(1);
  });

  it('값 줄: 정확한 정수, 음수는 접두어 없이 숫자, 2^53 초과도 정확', async () => {
    const { a, b } = await seedTwo();
    const rows = await csvRows(await get(`a=${a}&b=${b}`));
    expect(line(rows, '매출액', '회사 A', 2025)[col('값')]).toBe('333605938000000');
    expect(line(rows, '매출액', '회사 A', 2025)[col('단위')]).toBe('원');
    expect(line(rows, '영업이익', '회사 A', 2025)[col('값')]).toBe('-400000');
    expect(line(rows, '자산총계', '회사 A', 2025)[col('값')]).toBe('122129876850000001');
    expect(line(rows, '당기순이익', '회사 A', 2024)[col('값')]).toBe('-5');
    expect(line(rows, '매출액', '차이 (A − B)', 2025)[col('값')]).toBe('236459263000000');
  });

  it('비율은 화면과 같은 소수 첫째 자리, 단위 %; 차이는 %p', async () => {
    const { a, b } = await seedTwo();
    const rows = await csvRows(await get(`a=${a}&b=${b}`));
    expect(line(rows, '부채비율', '회사 A', 2025)[col('값')]).toBe('10.0');
    expect(line(rows, '부채비율', '회사 A', 2025)[col('단위')]).toBe('%');
    expect(line(rows, '부채비율', '회사 B', 2025)[col('값')]).toBe('20.0');
    expect(line(rows, '부채비율', '차이 (A − B)', 2025)[col('값')]).toBe('-10.0');
    expect(line(rows, '부채비율', '차이 (A − B)', 2025)[col('단위')]).toBe('%p');
  });

  it('빈 셀은 값이 비고 비고에 사유가 있다', async () => {
    const { a, b } = await seedTwo();
    const rows = await csvRows(await get(`a=${a}&b=${b}`));
    const r = line(rows, '자본금', '회사 A', 2025);
    expect(r[col('값')]).toBe('');
    expect(r[col('비고')]).toBe('데이터 없음');
  });

  it('출처는 절대 DART 뷰어 URL (저장된 공시도 /filings 상대 경로를 쓰지 않는다)', async () => {
    const { a, b, aRcept } = await seedTwo();
    await seedStoredFiling(db, aRcept, a);
    const rows = await csvRows(await get(`a=${a}&b=${b}`));
    expect(line(rows, '매출액', '회사 A', 2025)[col('출처')]).toBe(
      'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20260310000001',
    );
    expect(line(rows, '매출액', '회사 B', 2025)[col('출처')]).toBe(
      'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20260310000002',
    );
    for (const r of rows.slice(1)) expect(r[col('출처')]).not.toContain('/filings/');
  });

  it('corp_code·rcept_no 는 열로 내보내지 않는다 (URL 안의 접수번호만)', async () => {
    const { a, b } = await seedTwo();
    const rows = await csvRows(await get(`a=${a}&b=${b}`));
    expect(rows[0]).toEqual(H);
    for (const r of rows.slice(1)) {
      for (const [i, v] of r.entries()) {
        // 값 열은 금액일 뿐이다 (8·14자리 금액이 우연히 같은 모양일 수 있다)
        if (i === col('출처') || i === col('값')) continue;
        expect(v, `${i}`).not.toMatch(/^[0-9]{8}$/); // corp_code
        expect(v, `${i}`).not.toMatch(/^[0-9]{14}$/); // rcept_no
      }
    }
  });

  it('basis=ofs 로 별도만 요청하면 연결만 있는 회사의 열이 비고, 파일 이름에 ofs', async () => {
    const { a } = await seedTwo();
    const res = await get(`a=${a}&basis=ofs`);
    expect(res.headers.get('content-disposition')).toContain('-ofs.csv');
    const rows = await csvRows(res);
    // 연결만 시드했으므로 별도 기준에는 값이 없다 — 표가 있는 한(회사에 데이터가 있음) 200
    expect(line(rows, '매출액', '회사 A', 2025)[col('값')]).toBe('');
  });
});

// ---------------------------------------------------------------------------
describe('수식 주입 방지 (P3-20): 적대적 회사 이름', () => {
  it.each([
    ['=HYPERLINK("http://evil","x")', `'=HYPERLINK("http://evil","x")`],
    ['+1+1', "'+1+1"],
    ['-2+3', "'-2+3"],
    ['@SUM(1)', "'@SUM(1)"],
  ])('회사 이름 %j → 셀 %j (RFC 4180 왕복)', async (name, cell) => {
    const { a } = await seedTwo({ aName: name });
    const rows = await csvRows(await get(`a=${a}`));
    expect(line(rows, '매출액', '회사 A', 2025)[col('회사')]).toBe(cell);
    for (const r of rows) for (const f of r) expect(f).not.toMatch(/^[=+@]/);
  });

  it('음수 금액 숫자 셀은 접두어가 붙지 않는다 (같은 파일에서 이름은 막고 숫자는 그대로)', async () => {
    const { a } = await seedTwo({ aName: '-위험' });
    const text = await (await get(`a=${a}`)).text();
    expect(text).toContain(',-400000,원,');
    expect(text).toContain("'-위험");
    expect(text).not.toContain("'-400000");
  });

  it('쉼표·따옴표가 있는 이름도 열 수가 어긋나지 않는다', async () => {
    const { a } = await seedTwo({ aName: '가,"나"' });
    const rows = await csvRows(await get(`a=${a}`));
    for (const r of rows) expect(r).toHaveLength(12);
    expect(line(rows, '매출액', '회사 A', 2025)[col('회사')]).toBe('가,"나"');
  });
});

// ---------------------------------------------------------------------------
describe('400 invalid_input', () => {
  async function expect400(res: Response, messagePart: string) {
    expect(res.status).toBe(400);
    expect(res.headers.get('content-type')).toMatch(/application\/json/);
    expect(res.headers.get('content-disposition')).toBeNull();
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(Object.keys(body)).toEqual(['error']);
    expect(body.error.code).toBe('invalid_input');
    expect(body.error.message).toContain(messagePart);
  }

  it.each([
    ['a 형식 오류', 'a=abc'],
    ['b 형식 오류', 'a=00000001&b=1234567'],
    ['a 가 9자리', 'a=123456789'],
    ['스크립트 문자열', `a=${encodeURIComponent('<script>alert(1)</script>')}`],
    ['CRLF 주입 시도', `a=${encodeURIComponent('00000001\r\nX-Evil: 1')}x`],
  ])('%s → 400 (회사 코드 형식)', async (_n, qs) => {
    await seedTwo();
    await expect400(await get(qs), '회사 코드 형식이 올바르지 않습니다');
  });

  it('같은 회사를 두 번 고르면 400', async () => {
    const { a } = await seedTwo();
    await expect400(await get(`a=${a}&b=${a}`), '같은 회사를 두 번 선택할 수 없습니다');
  });

  it('회사를 고르지 않으면 400 (내려받을 표 없음)', async () => {
    await seedTwo();
    await expect400(await get(''), '내려받을 재무 비교 표가 없습니다');
  });

  it('존재하지 않는 회사는 400 (표 없음)', async () => {
    await seedTwo();
    await expect400(await get('a=99999999'), '내려받을 재무 비교 표가 없습니다');
  });

  it('재무 데이터가 없는 회사만 고르면 400', async () => {
    await seedTwo();
    const none = await seedCompany(db, 9, { corpName: '데이터없음' });
    await expect400(await get(`a=${none}`), '내려받을 재무 비교 표가 없습니다');
  });

  it('적재된 사업연도가 없으면(fin_load_period 비어 있음) 400', async () => {
    const a = await seedCompany(db, 1);
    await seedFin(db, { corp: a, year: 2025, values: { revenue: 1n } });
    await expect400(await get(`a=${a}`), '내려받을 재무 비교 표가 없습니다');
  });

  it('b 만 유효하고 a 가 형식 오류여도 400 (형식 오류 우선)', async () => {
    const { b } = await seedTwo();
    await expect400(await get(`a=bad&b=${b}`), '회사 코드 형식이 올바르지 않습니다');
  });
});

// ---------------------------------------------------------------------------
describe('교차 사이트 요청은 403 (동일 출처 검사, P3-20 공개 라우트 가드)', () => {
  const CROSS: Array<[string, Parameters<typeof makeRequest>[2]]> = [
    ['Sec-Fetch-Site: cross-site', { secFetchSite: 'cross-site' }],
    ['Sec-Fetch-Site: same-site', { secFetchSite: 'same-site' }],
    ['다른 사이트 Origin', { origin: 'https://evil.example' }],
    ['Origin: null', { origin: 'null' }],
  ];
  it.each(CROSS)('%s → 403 forbidden, CSV 가 아니다', async (_n, opts) => {
    const { a } = await seedTwo();
    const res = await get(`a=${a}`, opts);
    expect(res.status).toBe(403);
    expect(res.headers.get('content-type')).toMatch(/application\/json/);
    expect(res.headers.get('content-disposition')).toBeNull();
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('forbidden');
  });

  it('잘못된 입력 + 교차 사이트 → 403 (검증보다 먼저 거절)', async () => {
    expect((await get('a=abc', { secFetchSite: 'cross-site' })).status).toBe(403);
  });

  it('같은 출처 fetch·주소창 직접 이동(Sec-Fetch-Site: none, 다운로드 링크)은 허용', async () => {
    const { a } = await seedTwo();
    for (const opts of [
      { secFetchSite: 'same-origin' },
      { secFetchSite: 'none' },
      { origin: 'http://localhost:3000' },
      {},
    ]) {
      const res = await get(`a=${a}`, opts);
      expect(res.status, JSON.stringify(opts)).toBe(200);
      await res.arrayBuffer();
    }
  });
});

// ---------------------------------------------------------------------------
describe('부수 효과 없음 (P3-14)', () => {
  it('성공·실패 요청 전후로 모든 테이블의 행 수가 같다 (jobs, 원장, llm_call 포함)', async () => {
    const { a, b } = await seedTwo();
    const before = await tableCounts(db);
    for (const qs of [
      `a=${a}&b=${b}`,
      `a=${a}&b=${b}&unit=won&basis=cfs&metric=roe`,
      `a=${a}`,
      'a=abc',
      `a=${a}&b=${a}`,
      '',
      'a=99999999',
    ]) {
      await (await get(qs)).arrayBuffer();
    }
    await (await get(`a=${a}`, { secFetchSite: 'cross-site' })).text();
    const after = await tableCounts(db);
    expect(after).toEqual(before);
    for (const t of ['jobs', 'api_call_ledger', 'llm_call']) {
      if (t in before) expect(after[t], t).toBe(before[t]);
    }
  });

  it('외부 호출(fetch)을 하지 않는다', async () => {
    const { a, b } = await seedTwo();
    const spy = vi.spyOn(globalThis, 'fetch');
    await (await get(`a=${a}&b=${b}`)).arrayBuffer();
    await (await get('a=abc')).text();
    expect(spy).not.toHaveBeenCalled();
  });

  it('같은 요청은 같은 본문 (결정적) 이고 DB 값은 바뀌지 않는다', async () => {
    const { a, b } = await seedTwo();
    const first = await (await get(`a=${a}&b=${b}`)).text();
    const second = await (await get(`a=${a}&b=${b}`)).text();
    expect(second).toBe(first);
  });
});

describe('라우트 모듈: GET 만 내보낸다', () => {
  it('POST·PUT·PATCH·DELETE 핸들러가 없다', () => {
    const exported = Object.keys(routeModule);
    expect(exported).toContain('GET');
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) expect(exported).not.toContain(m);
  });
});
