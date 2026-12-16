// P4-M3 (P4-27, S13, P4-10): 공개 CSV 내려받기 GET /api/ownership/export?corpCode=
// 200 헤더·바이트(BOM, CRLF, UTF-8), 값 = 저장된 정확 문자열(2^53 초과 주식 수, 보고된 지분율 자릿수, NULL → 빈 칸),
// 수식 주입 방지, 400(형식)·404(회사 없음·관심 회사 아니고 데이터 없음·내보낼 행 없음)·403(교차 사이트),
// 부수 효과 없음(모든 테이블 행 수 불변, 외부 호출 없음), GET 만 내보냄, 방문자 본문 = 관리자 본문
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as routeModule from '@/app/api/ownership/export/route';
import { GET as exportCsv } from '@/app/api/ownership/export/route';
import { POST as login } from '@/app/api/auth/login/route';
import { OWNERSHIP_CSV_HEADER } from '@/lib/ownership-csv';
import { formatRate, formatShares } from '@/lib/ownership-format';
import { buildOwnershipDetailView, OWNERSHIP_COPY } from '@/lib/ownership-view';
import { getOwnershipDetail } from '@/server/queries/ownership';
import { createFakeClock } from '../../support/clock';
import { seedCompany, tableCounts } from '../../support/compare-seed';
import { parseCsv, parseCsvBytes } from '../../support/csv';
import { createTestDb, truncateAll } from '../../support/db';
import {
  seedChange,
  seedHolder,
  seedMajor,
  seedMember,
  seedMeta,
  seedPeriod,
  seedShare,
  seedSourceState,
} from '../../support/ownership-seed';
import { installWebDeps, loginAsAdmin, makeRequest, uninstallWebDeps } from '../../support/web';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-12-17T03:00:00.000Z');
const PATH = '/api/ownership/export';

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

const get = (qs: string, opts: Parameters<typeof makeRequest>[2] = {}) =>
  exportCsv(makeRequest('GET', `${PATH}?${qs}`, opts));

const H = [...OWNERSHIP_CSV_HEADER] as string[];
const col = (name: string) => H.indexOf(name);

async function csvRows(res: Response): Promise<string[][]> {
  expect(res.status).toBe(200);
  const { hasBom, rows } = parseCsvBytes(new Uint8Array(await res.arrayBuffer()));
  expect(hasBom).toBe(true);
  return rows;
}

const BIG_A = '9007199254740993'; // 2^53 + 1
const BIG_B = '123456789012345678';

/** 네 구획이 모두 있는 회사 (관심 회사). 이름은 합성 값이다 */
async function seedFull(n = 5, over: { holderName?: string; remark?: string } = {}) {
  const corp = await seedCompany(db, n, { corpName: `합성회사${n}` });
  await seedMember(db, corp);
  await seedSourceState(db, corp, 'majorstock', 'ok');
  await seedPeriod(db, { corp, source: 'hyslr', year: 2025 });
  await seedPeriod(db, { corp, source: 'hyslr_chg', year: 2025 });
  await seedPeriod(db, { corp, source: 'stock_tot', year: 2025 });
  await seedHolder(db, {
    corp,
    year: 2025,
    seq: 0,
    nm: over.holderName ?? '합성대주주',
    bsisCo: BIG_A,
    bsisRt: '10.50',
    trmendCo: BIG_B,
    trmendRt: '11.250',
    rm: over.remark ?? '-',
  });
  await seedHolder(db, {
    corp,
    year: 2025,
    seq: 1,
    isTotal: true,
    nm: '계',
    bsisCo: null,
    bsisRt: null,
    trmendCo: '1100000',
    trmendRt: '52.00',
    rm: null,
  });
  await seedChange(db, { corp, year: 2025, seq: 0, co: BIG_A, rt: '12.5' });
  await seedShare(db, { corp, year: 2025, seq: 0, istc: BIG_B, tesstk: null });
  await seedMajor(db, {
    corp,
    rceptNo: '20260310000001',
    rceptDt: '2026-03-10',
    stkqy: BIG_A,
    stkqyIrds: '-10000',
    stkrt: '5.250',
    stkrtIrds: '-0.10',
  });
  await seedMeta(db, { corp, rceptNo: '20190305000001', rceptDt: '2019-03-05' });
  return corp;
}

describe('200: 헤더와 바이트', () => {
  it('Content-Type, Content-Disposition(ASCII 파일 이름·KST 기준일), no-store, nosniff, 쿠키 없음', async () => {
    const corp = await seedFull();
    const res = await get(`corpCode=${corp}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe(
      `attachment; filename="ownership-${corp}-20261217.csv"`,
    );
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.getSetCookie?.() ?? []).toEqual([]);
    await res.arrayBuffer();
  });

  it('파일 이름 날짜는 KST 기준이다 (UTC 날짜와 다를 때)', async () => {
    const corp = await seedFull();
    clock.set('2026-12-17T16:30:00.000Z'); // KST 로는 12-18 01:30
    const res = await get(`corpCode=${corp}`);
    expect(res.headers.get('content-disposition')).toBe(
      `attachment; filename="ownership-${corp}-20261218.csv"`,
    );
    await res.arrayBuffer();
  });

  it('본문은 UTF-8 BOM(EF BB BF)으로 시작하고 머리글 첫 글자(구, EA B5 AC)가 이어지며 CRLF 로 끝난다', async () => {
    const corp = await seedFull();
    const bytes = new Uint8Array(await (await get(`corpCode=${corp}`)).arrayBuffer());
    expect([bytes[0], bytes[1], bytes[2]]).toEqual([0xef, 0xbb, 0xbf]);
    expect([bytes[3], bytes[4], bytes[5]]).toEqual([0xea, 0xb5, 0xac]);
    expect([bytes.at(-2), bytes.at(-1)]).toEqual([0x0d, 0x0a]);
  });

  it('머리글 13열, 한글이 UTF-8 로 해석되고 줄바꿈은 CRLF 뿐이다', async () => {
    const corp = await seedFull();
    const res = await get(`corpCode=${corp}`);
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await res.arrayBuffer());
    expect(text.slice(1).split('\r\n')[0]).toBe(H.join(','));
    expect(H).toHaveLength(13);
    expect(text).toContain('최대주주 현황');
    expect(text).toContain('합성대주주');
    expect(text.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    expect(text).not.toContain('�');
  });

  it('모든 줄이 13열이고 네 구획이 화면 순서대로 있다', async () => {
    const corp = await seedFull();
    const rows = await csvRows(await get(`corpCode=${corp}`));
    expect(rows[0]).toEqual(H);
    for (const r of rows) expect(r).toHaveLength(13);
    const order: string[] = [];
    for (const r of rows.slice(1)) if (order.at(-1) !== r[0]) order.push(r[0]!);
    expect(order).toEqual(['최대주주 현황', '최대주주 변동', '5% 대량보유', '주식 수']);
  });

  it('이전 관심 회사도 데이터가 있으면 내려받을 수 있다 (화면이 ok 인 조건과 같다)', async () => {
    const corp = await seedCompany(db, 6);
    await seedMember(db, corp, { from: '2026-01-01T00:00:00Z', to: '2026-06-01T00:00:00Z' });
    await seedPeriod(db, { corp, source: 'hyslr', year: 2024 });
    await seedHolder(db, { corp, year: 2024, seq: 0 });
    const rows = await csvRows(await get(`corpCode=${corp}`));
    expect(rows.length).toBeGreaterThan(1);
  });
});

describe('값: 저장된 정확한 문자열 (ADR-121)', () => {
  it('2^53 초과 주식 수가 정확하다 (최대주주·변동·5% 보유·발행주식 총수 모두)', async () => {
    const corp = await seedFull();
    const text = await (await get(`corpCode=${corp}`)).text();
    for (const exact of [BIG_A, BIG_B]) expect(text).toContain(`,${exact},주,`);
    expect(text).not.toContain('9007199254740992');
    expect(text).not.toContain('9007199254740996');
    expect(text).not.toContain('e+');
  });

  it('지분율은 저장된 소수 자릿수 그대로이고 단위는 %, 증감은 %p 이다', async () => {
    const corp = await seedFull();
    const rows = await csvRows(await get(`corpCode=${corp}`));
    const find = (section: string, item: string) =>
      rows.find((r) => r[col('구획')] === section && r[col('항목')] === item)!;
    expect(find('최대주주 현황', '기초 지분율')[col('값')]).toBe('10.50');
    expect(find('최대주주 현황', '기말 지분율')[col('값')]).toBe('11.250');
    expect(find('최대주주 변동', '지분율')[col('값')]).toBe('12.5');
    expect(find('5% 대량보유', '보유 비율')[col('값')]).toBe('5.250');
    expect(find('5% 대량보유', '보유 비율 증감')[col('값')]).toBe('-0.10');
    expect(find('5% 대량보유', '보유 비율 증감')[col('단위')]).toBe('%p');
    expect(find('최대주주 현황', '기말 지분율')[col('단위')]).toBe('%');
  });

  it('NULL 은 값·단위가 모두 빈칸이다 (0 이 아니다): 합계 행의 기초 값, 자기주식수', async () => {
    const corp = await seedFull();
    const rows = await csvRows(await get(`corpCode=${corp}`));
    const totalBasis = rows.filter(
      (r) =>
        r[col('이름·구분')] === '계' &&
        r[col('구획')] === '최대주주 현황' &&
        r[col('항목')]?.startsWith('기초'),
    );
    expect(totalBasis).toHaveLength(2);
    for (const r of totalBasis) {
      expect(r[col('값')]).toBe('');
      expect(r[col('단위')]).toBe('');
      expect(r[col('보고 구분')]).toBe('합계 행');
    }
    const treasury = rows.find((r) => r[col('항목')] === '자기주식수')!;
    expect(treasury[col('값')]).toBe('');
    expect(treasury[col('단위')]).toBe('');
  });

  it('값에 formatShares·formatRate 를 적용하면 화면 칸 문자열과 같다', async () => {
    const corp = await seedFull();
    const view = buildOwnershipDetailView(await getOwnershipDetail(corp), { isAdmin: false });
    if (view.kind !== 'ok') throw new Error(view.kind);
    const rows = await csvRows(await get(`corpCode=${corp}`));
    const major = rows.filter(
      (r) => r[col('구획')] === '최대주주 현황' && r[col('이름·구분')] === '합성대주주',
    );
    const screen = view.major.reports[0]!.rows.find((r) => r.name === '합성대주주')!;
    const get2 = (item: string) => major.find((r) => r[col('항목')] === item)![col('값')];
    const t = (c: { kind: string; text?: string }) => (c.kind === 'value' ? c.text : '—');
    expect(formatShares(get2('기말 주식 수'))).toBe(t(screen.trmendCount));
    expect(formatRate(get2('기말 지분율'))).toBe(t(screen.trmendRate));
    expect(formatShares(get2('기초 주식 수'))).toBe(t(screen.bsisCount));
  });

  it('출처는 DART 원문 뷰어 절대 URL 이다 (저장된 공시여도 /filings 상대 경로가 아니다)', async () => {
    const corp = await seedFull();
    const rows = await csvRows(await get(`corpCode=${corp}`));
    for (const r of rows.slice(1)) {
      expect(r[col('출처')]).toMatch(
        /^https:\/\/dart\.fss\.or\.kr\/dsaf001\/main\.do\?rcpNo=\d{14}$/,
      );
      expect(r[col('출처')]).not.toContain('/filings/');
    }
  });

  it('corp_code·rcept_no 는 열로 내보내지 않는다 (URL 안의 접수번호만)', async () => {
    const corp = await seedFull();
    const rows = await csvRows(await get(`corpCode=${corp}`));
    for (const r of rows.slice(1)) {
      for (const [i, v] of r.entries()) {
        if (i === col('출처') || i === col('값')) continue;
        expect(v, `${i}`).not.toMatch(/^[0-9]{14}$/);
        expect(v, `${i}`).not.toBe(corp);
      }
    }
  });

  async function seedMajors(n: number, corpN: number): Promise<string> {
    const corp = await seedCompany(db, corpN);
    await seedMember(db, corp);
    await seedSourceState(db, corp, 'majorstock', 'ok');
    for (let i = 0; i < n; i++) {
      await seedMajor(db, {
        corp,
        rceptNo: `2026031${String(i).padStart(7, '0')}`,
        rceptDt: '2026-03-10',
        repror: `합성보고자${i}`,
      });
    }
    return corp;
  }

  it('5% 대량보유는 화면과 같은 300건 한도에서 자르고 구획 끝에 알림 1줄을 붙인다', async () => {
    const corp = await seedMajors(301, 7);
    const rows = await csvRows(await get(`corpCode=${corp}`));
    // 수치 행 300건 × 4줄 + 알림 1줄
    expect(rows.length - 1).toBe(300 * 4 + 1);
    const notice = rows[rows.length - 1]!;
    expect(notice).toHaveLength(13);
    expect(notice[col('구획')]).toBe('5% 대량보유');
    expect(notice[col('비고')]).toBe(OWNERSHIP_COPY.timelineTruncated);
    for (const h of H) {
      if (h === '구획' || h === '비고') continue;
      expect(notice[col(h)], h).toBe('');
    }
    expect(rows.filter((r) => r[col('비고')] === OWNERSHIP_COPY.timelineTruncated)).toHaveLength(1);
  });

  it('정확히 300건이면 알림 줄이 없다 (경계)', async () => {
    const corp = await seedMajors(300, 8);
    const rows = await csvRows(await get(`corpCode=${corp}`));
    expect(rows.length - 1).toBe(300 * 4);
    expect(rows.some((r) => r[col('비고')] === OWNERSHIP_COPY.timelineTruncated)).toBe(false);
  });

  it('알림 줄은 주식 수 구획보다 앞이고 5% 구획의 마지막 줄이다', async () => {
    const corp = await seedMajors(301, 9);
    await seedPeriod(db, { corp, source: 'stock_tot', year: 2025 });
    await seedShare(db, { corp, year: 2025, seq: 0, istc: BIG_B, tesstk: null });
    const rows = (await csvRows(await get(`corpCode=${corp}`))).slice(1);
    const idx = rows.findIndex((r) => r[col('비고')] === OWNERSHIP_COPY.timelineTruncated);
    expect(idx).toBe(300 * 4);
    expect(rows[idx + 1]![col('구획')]).toBe('주식 수');
    expect(rows.slice(0, idx).every((r) => r[col('구획')] === '5% 대량보유')).toBe(true);
  });
});

describe('수식 주입 방지 (ADR-108): 보유자 이름·비고는 제출인이 쓴 자유 텍스트', () => {
  it.each([
    ['=HYPERLINK("http://evil","x")', `'=HYPERLINK("http://evil","x")`],
    ['+1+1', "'+1+1"],
    ['-2+3', "'-2+3"],
    ['@SUM(1)', "'@SUM(1)"],
    ['\tcmd', "'\tcmd"],
  ])('보유자 이름 %j → 셀 %j (RFC 4180 왕복)', async (name, cell) => {
    const corp = await seedFull(5, { holderName: name });
    const rows = await csvRows(await get(`corpCode=${corp}`));
    const hit = rows.find(
      (r) => r[col('구획')] === '최대주주 현황' && r[col('이름·구분')] === cell,
    );
    expect(hit, JSON.stringify(cell)).toBeDefined();
    for (const r of rows) for (const f of r) expect(f, JSON.stringify(f)).not.toMatch(/^[=+@\t\r]/);
  });

  it('비고의 DART 자리표시 "-" 와 수식 문자열도 텍스트로 중화되고, 음수 숫자 셀은 접두어가 없다', async () => {
    const corp = await seedFull(5, { remark: '=1+1' });
    const text = await (await get(`corpCode=${corp}`)).text();
    expect(text).toContain("'=1+1");
    expect(text).toContain(',-10000,주,');
    expect(text).not.toContain("'-10000");
  });

  it('쉼표·따옴표·줄바꿈이 있는 이름도 열 수가 어긋나지 않는다', async () => {
    const corp = await seedFull(5, { holderName: '가,"나"\n다' });
    const rows = await csvRows(await get(`corpCode=${corp}`));
    for (const r of rows) expect(r).toHaveLength(13);
    expect(rows.some((r) => r[col('이름·구분')] === '가,"나"\n다')).toBe(true);
  });

  it('XSS 문자열은 CSV 에서 그대로 텍스트다', async () => {
    const xss = '<script>window.__xss=1</script>';
    const corp = await seedFull(5, { holderName: xss });
    const rows = await csvRows(await get(`corpCode=${corp}`));
    expect(rows.some((r) => r[col('이름·구분')] === xss)).toBe(true);
  });
});

describe('400 invalid_input (회사 코드 형식)', () => {
  async function expect400(res: Response) {
    expect(res.status).toBe(400);
    expect(res.headers.get('content-type')).toMatch(/application\/json/);
    expect(res.headers.get('content-disposition')).toBeNull();
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(Object.keys(body)).toEqual(['error']);
    expect(body.error.code).toBe('invalid_input');
    expect(body.error.message).toContain('회사 코드 형식이 올바르지 않습니다');
  }

  it.each([
    ['쿼리 없음', ''],
    ['빈 값', 'corpCode='],
    ['7자리', 'corpCode=1234567'],
    ['9자리', 'corpCode=123456789'],
    ['문자 포함', 'corpCode=abcdefgh'],
    ['공백', `corpCode=${encodeURIComponent('0000000 ')}`],
    ['스크립트 문자열', `corpCode=${encodeURIComponent('<script>alert(1)</script>')}`],
    ['CRLF 주입 시도', `corpCode=${encodeURIComponent('00000001\r\nX-Evil: 1')}`],
    ['SQL 조각', `corpCode=${encodeURIComponent("0' OR '1'='1")}`],
    ['다른 이름의 매개변수', 'code=00000001'],
  ])('%s → 400', async (_n, qs) => {
    await seedFull(1);
    await expect400(await get(qs));
  });
});

describe('404 not_found (내려받을 지분 데이터 없음)', () => {
  async function expect404(res: Response) {
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toMatch(/application\/json/);
    expect(res.headers.get('content-disposition')).toBeNull();
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('not_found');
    expect(body.error.message).toBe('내려받을 지분 데이터가 없습니다.');
  }

  it('회사 목록에 없는 코드', async () => {
    await seedFull(1);
    await expect404(await get('corpCode=99999999'));
  });

  it('관심 회사가 아니고 지분 데이터가 없는 회사 (화면은 안내만 보인다)', async () => {
    const corp = await seedCompany(db, 2);
    await expect404(await get(`corpCode=${corp}`));
  });

  it('관심 회사이지만 아직 불러온 행이 없는 회사', async () => {
    const corp = await seedCompany(db, 3);
    await seedMember(db, corp);
    await expect404(await get(`corpCode=${corp}`));
  });

  it('출처 상태가 no_data/failed 뿐이고 내보낼 행이 없는 회사', async () => {
    const corp = await seedCompany(db, 4);
    await seedMember(db, corp);
    await seedSourceState(db, corp, 'majorstock', 'no_data');
    await seedPeriod(db, { corp, source: 'hyslr', year: 2025, status: 'failed' });
    await expect404(await get(`corpCode=${corp}`));
  });

  it('이전 관심 회사이고 데이터가 없으면 404', async () => {
    const corp = await seedCompany(db, 5);
    await seedMember(db, corp, { from: '2026-01-01T00:00:00Z', to: '2026-06-01T00:00:00Z' });
    await expect404(await get(`corpCode=${corp}`));
  });

  it('정정으로 대체된 대량보유 행뿐이면 내보낼 행이 없다', async () => {
    const corp = await seedCompany(db, 6);
    await seedMember(db, corp);
    await seedSourceState(db, corp, 'majorstock', 'ok');
    await seedMajor(db, {
      corp,
      rceptNo: '20260310000001',
      rceptDt: '2026-03-10',
      supersededAt: '2026-03-11T00:00:00.000Z',
    });
    await expect404(await get(`corpCode=${corp}`));
  });
});

describe('교차 사이트 요청은 403 (동일 출처 검사)', () => {
  const CROSS: Array<[string, Parameters<typeof makeRequest>[2]]> = [
    ['Sec-Fetch-Site: cross-site', { secFetchSite: 'cross-site' }],
    ['Sec-Fetch-Site: same-site', { secFetchSite: 'same-site' }],
    ['다른 사이트 Origin', { origin: 'https://evil.example' }],
    ['Origin: null', { origin: 'null' }],
  ];
  it.each(CROSS)('%s → 403 forbidden, CSV 가 아니다', async (_n, opts) => {
    const corp = await seedFull();
    const res = await get(`corpCode=${corp}`, opts);
    expect(res.status).toBe(403);
    expect(res.headers.get('content-type')).toMatch(/application\/json/);
    expect(res.headers.get('content-disposition')).toBeNull();
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('forbidden');
  });

  it('403 은 400·404 보다 먼저다 (잘못된 입력·없는 회사 + 교차 사이트)', async () => {
    expect((await get('corpCode=abc', { secFetchSite: 'cross-site' })).status).toBe(403);
    expect((await get('corpCode=99999999', { secFetchSite: 'cross-site' })).status).toBe(403);
  });

  it('같은 출처 fetch·주소창 직접 이동(Sec-Fetch-Site: none, 다운로드 링크)은 허용', async () => {
    const corp = await seedFull();
    for (const opts of [
      { secFetchSite: 'same-origin' },
      { secFetchSite: 'none' },
      { origin: 'http://localhost:3000' },
      {},
    ]) {
      const res = await get(`corpCode=${corp}`, opts);
      expect(res.status, JSON.stringify(opts)).toBe(200);
      await res.arrayBuffer();
    }
  });
});

describe('방문자와 관리자의 본문은 같다 (P4-9: 관리자 전용 값 없음)', () => {
  it('세션 쿠키가 있든 없든 바이트까지 같다', async () => {
    const corp = await seedFull();
    const visitor = new Uint8Array(await (await get(`corpCode=${corp}`)).arrayBuffer());
    const cookie = await loginAsAdmin(login);
    const adminRes = await get(`corpCode=${corp}`, { cookie });
    expect(adminRes.status).toBe(200);
    const admin = new Uint8Array(await adminRes.arrayBuffer());
    expect(Buffer.from(admin).equals(Buffer.from(visitor))).toBe(true);
  });

  it('오류 응답도 같다 (404)', async () => {
    const corp = await seedCompany(db, 2);
    const v = await (await get(`corpCode=${corp}`)).text();
    const cookie = await loginAsAdmin(login);
    const a = await (await get(`corpCode=${corp}`, { cookie })).text();
    expect(a).toBe(v);
  });

  it('본문에 오류 분류·DART 상태·실패 횟수 같은 진단 문구가 없다', async () => {
    const corp = await seedFull();
    await seedSourceState(db, corp, 'd001_list', 'failed', {
      errorClass: 'network',
      dartStatus: '020',
      failures: 3,
    });
    const text = await (await get(`corpCode=${corp}`)).text();
    expect(text).not.toMatch(/network|errorClass|error_class|dart_status|consecutive|020/);
  });
});

describe('부수 효과 없음 (P4-10)', () => {
  it('성공·실패 요청 전후로 모든 테이블의 행 수가 같다 (jobs, 원장, llm_call, 알림, 전송 포함)', async () => {
    const corp = await seedFull();
    const empty = await seedCompany(db, 2);
    const before = await tableCounts(db);
    for (const qs of [
      `corpCode=${corp}`,
      `corpCode=${corp}&extra=1`,
      `corpCode=${empty}`,
      'corpCode=abc',
      '',
      'corpCode=99999999',
    ]) {
      await (await get(qs)).arrayBuffer();
    }
    await (await get(`corpCode=${corp}`, { secFetchSite: 'cross-site' })).text();
    const after = await tableCounts(db);
    expect(after).toEqual(before);
    for (const t of ['jobs', 'api_call_ledger', 'llm_call', 'alert', 'notification_delivery']) {
      if (t in before) expect(after[t], t).toBe(before[t]);
    }
    // 대조: 행 수 세기가 실제로 변화를 감지한다
    await db.execute(
      sql`INSERT INTO jobs (queue, payload, dedupe_key) VALUES ('poll.run', '{}'::jsonb, 'control')`,
    );
    expect((await tableCounts(db)).jobs).toBe(before.jobs! + 1);
  });

  it('외부 호출(fetch)을 하지 않는다', async () => {
    const corp = await seedFull();
    const spy = vi.spyOn(globalThis, 'fetch');
    await (await get(`corpCode=${corp}`)).arrayBuffer();
    await (await get('corpCode=abc')).text();
    await (await get('corpCode=99999999')).text();
    expect(spy).not.toHaveBeenCalled();
  });

  it('같은 요청은 같은 본문(결정적)이고 저장된 값은 바뀌지 않는다', async () => {
    const corp = await seedFull();
    const first = await (await get(`corpCode=${corp}`)).text();
    const second = await (await get(`corpCode=${corp}`)).text();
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

// 파서가 작성기와 독립적임을 보이기 위해 공용 파서를 직접 쓴 왕복 검사
describe('왕복', () => {
  it('공용 RFC 4180 파서로 읽은 값이 본문 줄 수와 맞는다', async () => {
    const corp = await seedFull();
    const text = await (await get(`corpCode=${corp}`)).text();
    const rows = parseCsv(text.slice(1));
    // 최대주주 현황 2행 × 4 + 변동 2 + 5% 수치 4 + 목록 1 + 주식 수 6
    expect(rows.length - 1).toBe(8 + 2 + 4 + 1 + 6);
  });
});
