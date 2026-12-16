// P4-M3 (P4-27, S13, ADR-108): 지분 현황 CSV 빌더
// BOM·CRLF·13열 머리글, 구획 순서, 2^53 초과 정확 주식 수, 보고된 지분율 자릿수 유지, NULL → 값·단위 빈칸,
// 수식 주입 방지(선두 문자별), 화면 칸 문자열과의 동치, 출처는 절대 URL, 파일 이름은 ASCII
import { describe, expect, it } from 'vitest';
import { CSV_BOM, CSV_EOL } from '@/lib/compare-csv';
import {
  formatOwnDate,
  formatRate,
  formatRateDelta,
  formatShares,
  formatSignedShares,
} from '@/lib/ownership-format';
import {
  buildOwnershipCsv,
  OWNERSHIP_CSV_HEADER,
  OWNERSHIP_CSV_SECTIONS,
  OWNERSHIP_CSV_TOTAL_ROW,
  ownershipCsvFilename,
  ownershipCsvRecords,
} from '@/lib/ownership-csv';
import {
  buildOwnershipDetailView,
  OWNERSHIP_COPY,
  OWNERSHIP_TIMELINE_LIMIT,
  type OwnershipDetailDTO,
  type OwnershipSourceRefDTO,
} from '@/lib/ownership-view';

type Found = Extract<OwnershipDetailDTO, { kind: 'found' }>;

const opts = { viewerUrl: (no: string) => `https://dart.example/view?rcpNo=${no}` };
const dartRef = (no: string): OwnershipSourceRefDTO => ({
  rceptNo: no,
  href: `https://dart.example/view?rcpNo=${no}`,
  kind: 'dart',
});
const filingRef = (no: string): OwnershipSourceRefDTO => ({
  rceptNo: no,
  href: `/filings/${no}`,
  kind: 'filing',
});

function base(over: Partial<Found> = {}): Found {
  return {
    kind: 'found',
    asOfDate: '2026-12-17',
    recentCutoff: '2025-12-17',
    corp: {
      corpCode: '00000001',
      corpName: '가나다',
      stockCode: '100001',
      isWatched: true,
      wasWatched: true,
    },
    pending: false,
    sourceStates: [{ source: 'majorstock', status: 'ok', fetchedAt: '2026-12-16T03:30:00.000Z' }],
    periodReports: [],
    holders: [],
    changes: [],
    shareTotals: [],
    majors: [],
    majorStats: { supersededCount: 0, windowStart: null, recentCount: 0 },
    metas: [],
    ...over,
  };
}

const report = (source: string, year: number, status = 'ok') =>
  ({
    source,
    bsnsYear: year,
    status,
    rceptNo: status === 'ok' ? `${year + 1}0315000001` : null,
    stlmDt: `${year}-12-31`,
    fetchedAt: null,
    // 저장된 공시 링크여도 CSV 출처는 항상 DART 절대 URL 이다
    link: status === 'ok' ? filingRef(`${year + 1}0315000001`) : null,
  }) as Found['periodReports'][number];

const holder = (year: number, seq: number, over: Partial<Found['holders'][number]> = {}) => ({
  bsnsYear: year,
  seq,
  nm: `주주${seq}`,
  nmKey: `주주${seq}`,
  relate: '본인',
  stockKnd: '보통주',
  isTotal: false,
  bsisCount: '9007199254740993',
  bsisRate: '10.50',
  trmendCount: '9007199254740995',
  trmendRate: '11.250',
  rm: '-',
  ...over,
});

const change = (year: number, seq: number, over: Partial<Found['changes'][number]> = {}) => ({
  bsnsYear: year,
  seq,
  changeOn: '2025-06-01',
  holderName: '변동주주',
  count: '123456789012345678',
  rate: '12.5',
  cause: '장내매수',
  rm: null,
  ...over,
});

const share = (year: number, seq: number, over: Partial<Found['shareTotals'][number]> = {}) => ({
  bsnsYear: year,
  seq,
  se: '보통주',
  isuStockTotqy: '9000000000000000000',
  nowToIsuStockTotqy: '5919637922',
  nowToDcrsStockTotqy: '0',
  redc: null,
  profitIncnr: null,
  rdmstkRepy: null,
  etc: null,
  istcTotqy: '5919637922',
  tesstkCo: null,
  distbStockCo: '5919637921',
  ...over,
});

const major = (no: string, dt: string, over: Partial<Found['majors'][number]> = {}) => ({
  rceptNo: no,
  rceptDt: dt,
  reportTp: '일반',
  repror: '합성보고자',
  reprorKey: '합성보고자',
  stkqy: '9007199254740993',
  stkqyIrds: '-10000',
  stkrt: '5.250',
  stkrtIrds: '-0.10',
  reportResn: '단순 투자 목적',
  link: dartRef(no),
  ...over,
});

const meta = (no: string, dt: string, over: Partial<Found['metas'][number]> = {}) => ({
  rceptNo: no,
  rceptDt: dt,
  reportNm: '주식등의대량보유상황보고서(일반)',
  flrNm: '합성제출인',
  isAmendment: false,
  link: dartRef(no),
  ...over,
});

/** 네 구획이 모두 있는 DTO */
function full(): Found {
  return base({
    periodReports: [
      report('hyslr', 2025),
      report('hyslr', 2023),
      report('hyslr_chg', 2025),
      report('stock_tot', 2025),
    ],
    holders: [
      holder(2025, 0),
      holder(2025, 1, { nm: '계', isTotal: true, trmendRate: '52.00' }),
      holder(2023, 0, { bsisCount: null, bsisRate: null }),
    ],
    changes: [change(2025, 0)],
    shareTotals: [share(2025, 0), share(2025, 1, { se: '우선주', distbStockCo: null })],
    majors: [major('20260310000001', '2026-03-10')],
    majorStats: { supersededCount: 0, windowStart: '2025-01-01', recentCount: 1 },
    metas: [meta('20190305000001', '2019-03-05')],
  });
}

/** RFC 4180 파서 (큰따옴표, 따옴표 안의 쉼표·줄바꿈). 줄 끝은 CRLF 만 인정한다 */
function parseCsv(body: string): string[][] {
  expect(body.startsWith(CSV_BOM)).toBe(true);
  const src = body.slice(1);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' && src[i + 1] === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i++;
    } else field += ch;
  }
  expect(field).toBe('');
  expect(row).toEqual([]);
  return rows;
}

const COL = Object.fromEntries(OWNERSHIP_CSV_HEADER.map((h, i) => [h, i])) as Record<
  (typeof OWNERSHIP_CSV_HEADER)[number],
  number
>;
const cell = (r: string[], h: (typeof OWNERSHIP_CSV_HEADER)[number]) => r[COL[h]]!;

describe('머리글·인코딩·줄바꿈 (ADR-108, S13)', () => {
  it('머리글은 13열이고 정해진 순서다', () => {
    expect([...OWNERSHIP_CSV_HEADER]).toEqual([
      '구획',
      '사업연도',
      '결산 기준일',
      '보고·변동일',
      '이름·구분',
      '관계',
      '주식 종류',
      '보고 구분',
      '항목',
      '값',
      '단위',
      '비고',
      '출처',
    ]);
  });

  it('UTF-8 BOM 으로 시작하고 모든 줄이 CRLF 로 끝난다 (마지막 줄 포함, 맨 LF 없음)', () => {
    const body = buildOwnershipCsv(full(), opts);
    expect(body.charCodeAt(0)).toBe(0xfeff);
    expect(body.endsWith(CSV_EOL)).toBe(true);
    // 따옴표 밖의 LF 는 항상 CR 뒤에 온다
    expect(body.replace(/\r\n/g, '').includes('\n')).toBe(false);
    const bytes = Buffer.from(body, 'utf8');
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(parseCsv(body)[0]).toEqual([...OWNERSHIP_CSV_HEADER]);
  });

  it('모든 줄이 13열이다', () => {
    const rows = parseCsv(buildOwnershipCsv(full(), opts));
    for (const r of rows) expect(r).toHaveLength(13);
  });

  it('데이터가 없으면 머리글 한 줄뿐이고 records 는 비어 있다 (라우트가 404)', () => {
    const dto = base();
    expect(ownershipCsvRecords(dto, opts)).toEqual([]);
    expect(buildOwnershipCsv(dto, opts)).toBe(
      `${CSV_BOM}${OWNERSHIP_CSV_HEADER.join(',')}${CSV_EOL}`,
    );
  });

  it('출력은 한글을 그대로 담고 UTF-8 로 되돌려도 같다', () => {
    const body = buildOwnershipCsv(full(), opts);
    expect(Buffer.from(body, 'utf8').toString('utf8')).toBe(body);
    expect(body).toContain('최대주주 현황');
  });
});

describe('구획 순서와 줄 수', () => {
  it('구획 순서는 최대주주 현황 → 최대주주 변동 → 5% 대량보유 → 주식 수 이다', () => {
    const rows = parseCsv(buildOwnershipCsv(full(), opts)).slice(1);
    const order: string[] = [];
    for (const r of rows) if (order[order.length - 1] !== r[0]) order.push(r[0]!);
    expect(order).toEqual([
      OWNERSHIP_CSV_SECTIONS.major,
      OWNERSHIP_CSV_SECTIONS.change,
      OWNERSHIP_CSV_SECTIONS.large,
      OWNERSHIP_CSV_SECTIONS.shares,
    ]);
    expect(Object.values(OWNERSHIP_CSV_SECTIONS)).toEqual([
      '최대주주 현황',
      '최대주주 변동',
      '5% 대량보유',
      '주식 수',
    ]);
  });

  it('최대주주 현황: 주주 행마다 4줄(기초·기말 주식 수, 지분율), 사업연도 내림차순·seq 순', () => {
    const rows = parseCsv(buildOwnershipCsv(full(), opts)).filter(
      (r) => r[0] === OWNERSHIP_CSV_SECTIONS.major,
    );
    // 2025: 주주0, 계 / 2023: 주주0 → 3 행 × 4 줄
    expect(rows).toHaveLength(12);
    expect(rows.map((r) => cell(r, '항목')).slice(0, 4)).toEqual([
      '기초 주식 수',
      '기초 지분율',
      '기말 주식 수',
      '기말 지분율',
    ]);
    expect(rows.map((r) => [cell(r, '사업연도'), cell(r, '이름·구분')])).toEqual([
      ...Array(4).fill(['2025', '주주0']),
      ...Array(4).fill(['2025', '계']),
      ...Array(4).fill(['2023', '주주0']),
    ]);
    // 합계 행 표시, 결산 기준일, 관계·주식 종류·비고
    const total = rows.filter((r) => cell(r, '이름·구분') === '계');
    expect(total.every((r) => cell(r, '보고 구분') === OWNERSHIP_CSV_TOTAL_ROW)).toBe(true);
    expect(OWNERSHIP_CSV_TOTAL_ROW).toBe('합계 행');
    expect(rows[0]![COL['보고 구분']]).toBe('');
    expect(cell(rows[0]!, '결산 기준일')).toBe('2025.12.31');
    expect(cell(rows[0]!, '관계')).toBe('본인');
    expect(cell(rows[0]!, '주식 종류')).toBe('보통주');
    // DART 가 비고에 자주 쓰는 '-' 도 텍스트 셀이라 수식 선두 문자로 중화된다 (ADR-108, 보수적 동작)
    expect(cell(rows[0]!, '비고')).toBe("'-");
  });

  it('최대주주 변동: 행마다 2줄(소유 주식 수, 지분율), 변동일·원인·이름', () => {
    const rows = parseCsv(buildOwnershipCsv(full(), opts)).filter(
      (r) => r[0] === OWNERSHIP_CSV_SECTIONS.change,
    );
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => [cell(r, '항목'), cell(r, '값'), cell(r, '단위')])).toEqual([
      ['소유 주식 수', '123456789012345678', '주'],
      ['지분율', '12.5', '%'],
    ]);
    expect(cell(rows[0]!, '보고·변동일')).toBe('2025.06.01');
    expect(cell(rows[0]!, '이름·구분')).toBe('변동주주');
    expect(cell(rows[0]!, '보고 구분')).toBe('장내매수');
  });

  it('5% 대량보유: 수치 행 4줄(주·주·%·%p), 목록(D001) 행은 항목·값·단위 없이 1줄과 사유 비고', () => {
    const rows = parseCsv(buildOwnershipCsv(full(), opts)).filter(
      (r) => r[0] === OWNERSHIP_CSV_SECTIONS.large,
    );
    // 접수일 내림차순: 수치 행(2026-03-10) 4줄 → 목록 행(2019-03-05) 1줄
    expect(rows).toHaveLength(5);
    expect(rows.slice(0, 4).map((r) => [cell(r, '항목'), cell(r, '값'), cell(r, '단위')])).toEqual([
      ['보유 주식 수', '9007199254740993', '주'],
      ['보유 주식 수 증감', '-10000', '주'],
      ['보유 비율', '5.250', '%'],
      ['보유 비율 증감', '-0.10', '%p'],
    ]);
    const first = rows[0]!;
    expect(cell(first, '보고·변동일')).toBe('2026.03.10');
    expect(cell(first, '이름·구분')).toBe('합성보고자');
    expect(cell(first, '보고 구분')).toBe('일반');
    expect(cell(first, '비고')).toBe('단순 투자 목적');
    const m = rows[4]!;
    expect(cell(m, '항목')).toBe('');
    expect(cell(m, '값')).toBe('');
    expect(cell(m, '단위')).toBe('');
    expect(cell(m, '보고·변동일')).toBe('2019.03.05');
    expect(cell(m, '이름·구분')).toBe('합성제출인');
    expect(cell(m, '보고 구분')).toBe('주식등의대량보유상황보고서(일반)');
    expect(cell(m, '비고')).toBe('2년 이전 보고 (수치 미제공)');
  });

  it('5% 대량보유: 창 안의 목록 행 비고는 "수치 자료 없음" 이다', () => {
    const dto = base({
      periodReports: [],
      majorStats: { supersededCount: 0, windowStart: '2019-01-01', recentCount: 0 },
      metas: [meta('20190305000001', '2019-03-05')],
    });
    const rows = parseCsv(buildOwnershipCsv(dto, opts)).slice(1);
    expect(rows).toHaveLength(1);
    expect(cell(rows[0]!, '비고')).toBe('수치 자료 없음');
  });

  it('5% 대량보유: 화면과 같은 300건 한도에서 자르고 구획 끝에 알림 1줄을 붙인다 (수치 행 300건 × 4줄 + 알림 1줄)', () => {
    const majors = Array.from({ length: OWNERSHIP_TIMELINE_LIMIT + 1 }, (_, i) =>
      major(`2026${String(1000000 - i).padStart(10, '0')}`, '2026-03-10'),
    );
    const dto = base({ majors });
    const rows = parseCsv(buildOwnershipCsv(dto, opts)).slice(1);
    expect(rows).toHaveLength(OWNERSHIP_TIMELINE_LIMIT * 4 + 1);
  });

  describe('300건 자르기 알림 줄', () => {
    const manyMajors = (n: number) =>
      Array.from({ length: n }, (_, i) =>
        major(`2026${String(1000000 - i).padStart(10, '0')}`, '2026-03-10'),
      );
    const NOTICE = OWNERSHIP_COPY.timelineTruncated;

    it('화면 문구와 같은 고정 문구이고, 13열이며 구획·비고 외 열은 모두 빈 값이다', () => {
      expect(NOTICE).toBe('가장 최근 300건만 표시합니다');
      const rows = parseCsv(buildOwnershipCsv(base({ majors: manyMajors(301) }), opts)).slice(1);
      const notice = rows[rows.length - 1]!;
      expect(notice).toHaveLength(13);
      expect(cell(notice, '구획')).toBe(OWNERSHIP_CSV_SECTIONS.large);
      expect(cell(notice, '비고')).toBe(NOTICE);
      for (const h of OWNERSHIP_CSV_HEADER) {
        if (h === '구획' || h === '비고') continue;
        expect(cell(notice, h), h).toBe('');
      }
    });

    it('잘렸을 때만 정확히 1줄이다: 300건 이하(경계 300)에는 없다', () => {
      for (const n of [1, OWNERSHIP_TIMELINE_LIMIT]) {
        const rows = parseCsv(buildOwnershipCsv(base({ majors: manyMajors(n) }), opts)).slice(1);
        expect(rows.filter((r) => cell(r, '비고') === NOTICE)).toHaveLength(0);
        expect(rows).toHaveLength(n * 4);
      }
      for (const n of [OWNERSHIP_TIMELINE_LIMIT + 1, OWNERSHIP_TIMELINE_LIMIT + 50]) {
        const rows = parseCsv(buildOwnershipCsv(base({ majors: manyMajors(n) }), opts)).slice(1);
        expect(rows.filter((r) => cell(r, '비고') === NOTICE)).toHaveLength(1);
      }
    });

    it('5% 대량보유 구획의 마지막 줄이고 주식 수 구획보다 앞이다 (구획 순서 유지)', () => {
      const dto = base({
        majors: manyMajors(OWNERSHIP_TIMELINE_LIMIT + 1),
        periodReports: [report('stock_tot', 2025)],
        shareTotals: [share(2025, 0)],
      });
      const rows = parseCsv(buildOwnershipCsv(dto, opts)).slice(1);
      const idx = rows.findIndex((r) => cell(r, '비고') === NOTICE);
      const last5 = rows.map((r) => r[0]).lastIndexOf(OWNERSHIP_CSV_SECTIONS.large);
      expect(idx).toBe(last5);
      expect(cell(rows[idx + 1]!, '구획')).toBe(OWNERSHIP_CSV_SECTIONS.shares);
      // 알림 앞은 모두 5% 대량보유 데이터 줄 (300건 × 4줄)
      expect(rows.slice(0, idx).every((r) => r[0] === OWNERSHIP_CSV_SECTIONS.large)).toBe(true);
      expect(idx).toBe(OWNERSHIP_TIMELINE_LIMIT * 4);
    });

    it('records 에도 포함되고 마지막 5% 줄과 같은 형태다 (라우트·링크가 같은 목록을 본다)', () => {
      const dto = base({ majors: manyMajors(OWNERSHIP_TIMELINE_LIMIT + 1) });
      const records = ownershipCsvRecords(dto, opts);
      expect(records).toHaveLength(OWNERSHIP_TIMELINE_LIMIT * 4 + 1);
      expect(records[records.length - 1]).toHaveLength(13);
    });

    it('잘리지 않은 출력은 알림 문구가 어디에도 없고 줄 수가 그대로다 (기존 출력 불변)', () => {
      const body = buildOwnershipCsv(full(), opts);
      expect(body).not.toContain(NOTICE);
      expect(parseCsv(body).filter((r) => r[0] === OWNERSHIP_CSV_SECTIONS.large)).toHaveLength(5);
    });

    it('목록(D001) 행이 섞여도 300건 자르기 뒤에 알림 1줄이다 (수치 행 + 목록 행 합쳐 301건)', () => {
      const dto = base({
        majors: manyMajors(OWNERSHIP_TIMELINE_LIMIT),
        metas: [meta('20190305000001', '2019-03-05')],
        majorStats: { supersededCount: 0, windowStart: '2019-01-01', recentCount: 300 },
      });
      const rows = parseCsv(buildOwnershipCsv(dto, opts)).slice(1);
      expect(rows.filter((r) => cell(r, '비고') === NOTICE)).toHaveLength(1);
      expect(cell(rows[rows.length - 1]!, '비고')).toBe(NOTICE);
    });

    it('알림 줄만으로 빈 내보내기가 비어 있지 않게 되지 않는다 (데이터가 없으면 records 가 비어 있다)', () => {
      expect(ownershipCsvRecords(base(), opts)).toEqual([]);
      // 데이터 줄이 없는 5% 구획은 알림도 없다
      const dto = base({ majors: [], metas: [] });
      expect(ownershipCsvRecords(dto, opts)).toEqual([]);
      expect(buildOwnershipCsv(dto, opts)).not.toContain(NOTICE);
    });
  });

  it('주식 수: 구분 행마다 화면 열 6개 (모두 주), 이름·구분은 se', () => {
    const rows = parseCsv(buildOwnershipCsv(full(), opts)).filter(
      (r) => r[0] === OWNERSHIP_CSV_SECTIONS.shares,
    );
    expect(rows).toHaveLength(12);
    expect(rows.slice(0, 6).map((r) => cell(r, '항목'))).toEqual([
      '발행할 주식의 총수',
      '현재까지 발행한 주식의 총수',
      '현재까지 감소한 주식의 총수',
      '발행주식의 총수',
      '자기주식수',
      '유통주식수',
    ]);
    expect(rows.slice(0, 6).every((r) => cell(r, '이름·구분') === '보통주')).toBe(true);
    expect(rows.slice(6).every((r) => cell(r, '이름·구분') === '우선주')).toBe(true);
    expect(rows.slice(0, 6).map((r) => cell(r, '값'))).toEqual([
      '9000000000000000000',
      '5919637922',
      '0',
      '5919637922',
      '',
      '5919637921',
    ]);
  });

  it('ok 가 아닌 보고(no_data·failed)의 행은 내보내지 않는다', () => {
    const dto = base({
      periodReports: [report('hyslr', 2025, 'failed'), report('hyslr', 2024, 'no_data')],
      holders: [holder(2025, 0), holder(2024, 0)],
    });
    expect(ownershipCsvRecords(dto, opts)).toEqual([]);
  });
});

describe('값: 정확 정수·보고된 자릿수·NULL (ADR-121)', () => {
  it('2^53 초과 주식 수가 정확하게 나온다 (Number 반올림 없음)', () => {
    const body = buildOwnershipCsv(full(), opts);
    for (const exact of [
      '9007199254740993',
      '9007199254740995',
      '123456789012345678',
      '9000000000000000000',
    ]) {
      expect(body, exact).toContain(`,${exact},`);
    }
    // 반올림되었을 값이 없다
    expect(body).not.toContain('9007199254740992,');
    expect(body).not.toContain('9007199254740996');
  });

  it('지분율은 보고된 소수 자릿수 그대로이고 % 기호·반올림이 없다', () => {
    const rows = parseCsv(buildOwnershipCsv(full(), opts)).filter(
      (r) => r[0] === OWNERSHIP_CSV_SECTIONS.major && cell(r, '사업연도') === '2025',
    );
    const rate = (item: string, name: string) =>
      rows.find((r) => cell(r, '항목') === item && cell(r, '이름·구분') === name)!;
    expect(cell(rate('기초 지분율', '주주0'), '값')).toBe('10.50');
    expect(cell(rate('기말 지분율', '주주0'), '값')).toBe('11.250');
    expect(cell(rate('기말 지분율', '계'), '값')).toBe('52.00');
    expect(cell(rate('기말 지분율', '주주0'), '단위')).toBe('%');
    expect(buildOwnershipCsv(full(), opts)).not.toMatch(/\d%(,|\r)/);
  });

  it('NULL·빈 값은 값과 단위를 모두 비운다 (0 이 아니다)', () => {
    const rows = parseCsv(buildOwnershipCsv(full(), opts)).filter(
      (r) =>
        r[0] === OWNERSHIP_CSV_SECTIONS.major &&
        cell(r, '사업연도') === '2023' &&
        ['기초 주식 수', '기초 지분율'].includes(cell(r, '항목')),
    );
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect(cell(r, '값')).toBe('');
      expect(cell(r, '단위')).toBe('');
    }
    // 실제 0 은 그대로 0 이다
    const z = buildOwnershipCsv(
      base({
        periodReports: [report('hyslr', 2025)],
        holders: [holder(2025, 0, { bsisCount: '0', bsisRate: '0.00', trmendCount: '0' })],
      }),
      opts,
    );
    expect(z).toContain(',0,주,');
    expect(z).toContain(',0.00,%,');
  });

  it('공백뿐인 값도 비운다', () => {
    const rows = parseCsv(
      buildOwnershipCsv(
        base({
          periodReports: [report('hyslr', 2025)],
          holders: [holder(2025, 0, { bsisCount: '  ' })],
        }),
        opts,
      ),
    ).slice(1);
    expect(cell(rows[0]!, '값')).toBe('');
    expect(cell(rows[0]!, '단위')).toBe('');
  });

  it('형식이 틀린 숫자는 텍스트로 낮춰 쓰고 수식 주입 방지를 적용한다 (방어)', () => {
    const rows = parseCsv(
      buildOwnershipCsv(
        base({
          periodReports: [report('hyslr', 2025)],
          holders: [holder(2025, 0, { bsisCount: '=1+1', bsisRate: '1e3', trmendCount: '007' })],
        }),
        opts,
      ),
    ).slice(1);
    expect(cell(rows[0]!, '값')).toBe("'=1+1");
    expect(cell(rows[1]!, '값')).toBe('1e3');
    expect(cell(rows[2]!, '값')).toBe('007');
  });

  it('음수 값은 수식이 아니라 숫자다 (접두 따옴표가 없다)', () => {
    const body = buildOwnershipCsv(full(), opts);
    expect(body).toContain(',-10000,주,');
    expect(body).toContain(',-0.10,%p,');
    expect(body).not.toContain("'-10000");
    expect(body).not.toContain("'-0.10");
  });

  it('사업연도 열은 숫자 칸이다', () => {
    const rows = parseCsv(buildOwnershipCsv(full(), opts)).filter((r) => r[0] === '최대주주 현황');
    expect(rows.every((r) => /^\d{4}$/.test(cell(r, '사업연도')))).toBe(true);
  });
});

describe('화면 칸 문자열과 같은 값 (불변식)', () => {
  it('값에 formatShares/formatRate 를 적용하면 화면 칸 문자열과 같다', () => {
    const dto = full();
    const view = buildOwnershipDetailView(dto, { isAdmin: false });
    if (view.kind !== 'ok') throw new Error('ok 아님');
    const rows = parseCsv(buildOwnershipCsv(dto, opts)).filter(
      (r) => r[0] === OWNERSHIP_CSV_SECTIONS.major && cell(r, '사업연도') === '2025',
    );
    const screen = view.major.reports.find((r) => r.caption.startsWith('2025'))!.rows;
    for (const s of screen) {
      const mine = rows.filter((r) => cell(r, '이름·구분') === s.name);
      const get = (item: string) =>
        cell(
          mine.find((r) => cell(r, '항목') === item)!,
          '값',
        );
      const t = (c: { kind: string; text?: string }) => (c.kind === 'value' ? c.text : '—');
      expect(formatShares(get('기초 주식 수')) ?? '—').toBe(t(s.bsisCount));
      expect(formatRate(get('기초 지분율')) ?? '—').toBe(t(s.bsisRate));
      expect(formatShares(get('기말 주식 수')) ?? '—').toBe(t(s.trmendCount));
      expect(formatRate(get('기말 지분율')) ?? '—').toBe(t(s.trmendRate));
    }
  });

  it('5% 대량보유 수치 행도 화면과 같다 (증감 부호·%p)', () => {
    const dto = full();
    const view = buildOwnershipDetailView(dto, { isAdmin: false });
    if (view.kind !== 'ok') throw new Error('ok 아님');
    const rows = parseCsv(buildOwnershipCsv(dto, opts)).filter(
      (r) => r[0] === OWNERSHIP_CSV_SECTIONS.large && cell(r, '항목') !== '',
    );
    const fig = view.large.timeline.find((r) => r.kind === 'figure')!;
    const t = (c: { kind: string; text?: string }) => (c.kind === 'value' ? c.text : '—');
    const get = (item: string) =>
      cell(
        rows.find((r) => cell(r, '항목') === item)!,
        '값',
      );
    expect(formatShares(get('보유 주식 수'))).toBe(t(fig.shares));
    expect(formatSignedShares(get('보유 주식 수 증감'))).toBe(t(fig.sharesDelta));
    expect(formatRate(get('보유 비율'))).toBe(t(fig.rate));
    expect(formatRateDelta(get('보유 비율 증감'))).toBe(t(fig.rateDelta));
  });

  it('날짜는 화면과 같은 YYYY.MM.DD 이다', () => {
    const rows = parseCsv(buildOwnershipCsv(full(), opts)).slice(1);
    for (const r of rows) {
      for (const h of ['결산 기준일', '보고·변동일'] as const) {
        const v = cell(r, h);
        if (v !== '') expect(v).toMatch(/^\d{4}\.\d{2}\.\d{2}$/);
      }
    }
    expect(formatOwnDate('2025-12-31')).toBe('2025.12.31');
  });
});

describe('출처 열 (절대 URL)', () => {
  it('저장된 공시가 있어도 /filings 상대 경로가 아니라 DART 절대 URL 이다', () => {
    const rows = parseCsv(buildOwnershipCsv(full(), opts)).slice(1);
    for (const r of rows) {
      expect(cell(r, '출처')).toMatch(/^https:\/\/dart\.example\/view\?rcpNo=\d{14}$/);
    }
    expect(buildOwnershipCsv(full(), opts)).not.toContain('/filings/');
  });

  it('접수번호가 없으면 출처가 비어 있다 (상대 경로로 대체하지 않는다)', () => {
    const dto = base({
      periodReports: [{ ...report('hyslr', 2025), rceptNo: null }],
      holders: [holder(2025, 0)],
    });
    const rows = parseCsv(buildOwnershipCsv(dto, opts)).slice(1);
    expect(rows.every((r) => cell(r, '출처') === '')).toBe(true);
  });

  it('corp_code·rcept_no 열이 없다', () => {
    expect([...OWNERSHIP_CSV_HEADER].join(',')).not.toMatch(/corp|rcept|접수번호|고유번호/i);
  });
});

describe('수식 주입 방지 (ADR-108): 이름·사유·비고 같은 외부 텍스트', () => {
  // 선두 문자: = + - @ TAB CR
  const LEADS: Array<[string, string]> = [
    ['=', '=cmd|calc'],
    ['+', '+1+1'],
    ['-', '-1+1'],
    ['@', '@SUM(A1)'],
    ['TAB', '\tcmd'],
    ['CR', '\rcmd'],
  ];

  function dtoWithName(name: string): Found {
    return base({
      periodReports: [report('hyslr', 2025), report('hyslr_chg', 2025), report('stock_tot', 2025)],
      holders: [holder(2025, 0, { nm: name, relate: name, stockKnd: name, rm: name })],
      changes: [change(2025, 0, { holderName: name, cause: name, rm: name })],
      shareTotals: [share(2025, 0, { se: name })],
      majors: [
        major('20260310000001', '2026-03-10', { repror: name, reportTp: name, reportResn: name }),
      ],
      majorStats: { supersededCount: 0, windowStart: '2025-01-01', recentCount: 1 },
      metas: [meta('20260311000001', '2026-03-11', { flrNm: name, reportNm: name })],
    });
  }

  for (const [label, value] of LEADS) {
    it(`선두 ${label}: 이름·관계·종류·비고·사유 칸이 ' 접두로 중화된다`, () => {
      const body = buildOwnershipCsv(dtoWithName(value), opts);
      const rows = parseCsv(body).slice(1);
      const textCols = ['이름·구분', '관계', '주식 종류', '보고 구분', '비고'] as const;
      let hits = 0;
      for (const r of rows) {
        for (const h of textCols) {
          const v = cell(r, h);
          if (v.includes(value.slice(1))) {
            hits++;
            expect(v, `${h}: ${JSON.stringify(v)}`).toBe(`'${value}`);
          }
        }
      }
      expect(hits).toBeGreaterThan(10);
      // 따옴표 접두 없이 수식 선두 문자로 시작하는 필드가 없다
      for (const r of rows) {
        for (const f of r)
          expect(/^[=+\-@\t\r]/.test(f) && !/^-?\d/.test(f), JSON.stringify(f)).toBe(false);
      }
    });
  }

  it('쉼표·큰따옴표·줄바꿈이 있는 이름은 RFC 4180 따옴표로 감싸고 왕복이 같다', () => {
    const name = '가,"나"\n다';
    const dto = dtoWithName(name);
    const body = buildOwnershipCsv(dto, opts);
    const rows = parseCsv(body).slice(1);
    expect(rows.some((r) => cell(r, '이름·구분') === name)).toBe(true);
    for (const r of rows) expect(r).toHaveLength(13);
  });

  it('XSS 문자열은 CSV 에서 그대로 텍스트다 (이스케이프·변형 없음)', () => {
    const xss = '<script>window.__xss=1</script>';
    const rows = parseCsv(buildOwnershipCsv(dtoWithName(xss), opts)).slice(1);
    expect(rows.some((r) => cell(r, '이름·구분') === xss)).toBe(true);
  });
});

describe('파일 이름 (ASCII 만, 헤더 주입 불가)', () => {
  it('회사 코드 8자리와 기준일로 만든다', () => {
    expect(ownershipCsvFilename('00126380', '2026-12-17')).toBe('ownership-00126380-20261217.csv');
  });

  it('형식이 맞지 않는 부분은 넣지 않는다', () => {
    expect(ownershipCsvFilename('1234', '2026-12-17')).toBe('ownership-20261217.csv');
    expect(ownershipCsvFilename('00126380', '2026/12/17')).toBe('ownership-00126380.csv');
    expect(ownershipCsvFilename('abc', 'x')).toBe('ownership.csv');
  });

  it('따옴표·줄바꿈·경로·비ASCII 를 넣을 수 없다', () => {
    for (const bad of ['"; x=1', '0012\r\nSet-Cookie: a=b', '../../etc', '가나다라마바사아']) {
      const name = ownershipCsvFilename(bad, bad);
      expect(name).toBe('ownership.csv');
      expect(/^[\x20-\x7e]+$/.test(name)).toBe(true);
      expect(name).not.toMatch(/["\r\n/\\]/);
    }
  });
});
