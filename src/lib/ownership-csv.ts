// 지분 현황 CSV 내려받기 (브라우저·서버 공용, isomorphic, 순수 함수, P4-M3 P4-27/S13).
//
// 형식 (ADR-108 방식을 그대로 따른다)
//   - 세로형(long): 값 하나가 한 줄. 머리글은 OWNERSHIP_CSV_HEADER (13열)
//   - 구획 순서: 최대주주 현황 → 최대주주 변동 → 5% 대량보유 → 주식 수 (화면 순서)
//     · 최대주주 현황: ok 인 사업보고서(사업연도 내림차순)마다 주주 행(seq 순)마다 기초·기말 주식 수와 지분율 4줄
//     · 최대주주 변동: ok 인 사업보고서마다 변동 행마다 소유 주식 수와 지분율 2줄
//     · 5% 대량보유: 화면 타임라인과 같은 합치기·300건 자르기. 수치 행은 4줄, 목록(D001) 행은 항목·값 없이 1줄
//       잘렸으면 구획 끝에 알림 1줄 (비고 = OWNERSHIP_COPY.timelineTruncated, 나머지 열은 구획 이름 외 빈 값)
//     · 주식 수: ok 인 사업연도마다 구분 행마다 화면의 6개 열
//   - 값: 주식 수는 정확 정수(bigint::text), 지분율은 보고된 자릿수 그대로의 정확 소수(numeric::text, % 없음).
//     값이 없으면 값·단위를 모두 비운다 (0 으로 쓰지 않는다). 날짜는 화면과 같은 'YYYY.MM.DD'
//   - 화면과 값 출처가 같다: formatShares·formatSignedShares·formatRate·formatRateDelta(값) === 화면 칸 문자열
//   - 출처: 언제나 DART 원문 뷰어 절대 URL ('/filings/...' 상대 경로는 쓰지 않는다). corp_code·rcept_no 열은 없다
//
// 인코딩·수식 주입 방지: compare-csv 의 CSV_BOM·CSV_EOL·csvLine 을 바꾸지 않고 쓴다 (ADR-108 규칙)
// 서버 모듈을 import 하지 않는다. Number 변환을 쓰지 않는다 (주식 수·지분율은 문자열 그대로).

import { CSV_BOM, CSV_EOL, csvLine, type CsvCell } from './compare-csv';
import { formatOwnDate } from './ownership-format';
import {
  OWNERSHIP_COPY,
  okPeriodReports,
  ownershipMetaRowLabel,
  ownershipTimelineEntries,
  type OwnershipFoundDTO,
  type OwnershipMajorRowDTO,
  type OwnershipMetaRowDTO,
} from './ownership-view';

/** 머리글 (13열) */
export const OWNERSHIP_CSV_HEADER = [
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
] as const;

/** 구획 이름 (CSV 첫 열) */
export const OWNERSHIP_CSV_SECTIONS = {
  major: '최대주주 현황',
  change: '최대주주 변동',
  large: '5% 대량보유',
  shares: '주식 수',
} as const;

/** 최대주주 현황 합계(계) 행의 보고 구분 */
export const OWNERSHIP_CSV_TOTAL_ROW = '합계 행';

/** 단위 */
const UNIT_SHARES = '주';
const UNIT_PERCENT = '%';
const UNIT_PERCENT_POINT = '%p';

export interface OwnershipCsvOptions {
  /** 접수번호 → DART 원문 뷰어 절대 URL (dartViewerUrl(env.DART_VIEWER_URL_TEMPLATE, rceptNo)) */
  viewerUrl: (rceptNo: string) => string;
}

const text = (v: string | null | undefined): CsvCell => ({ t: 'text', v: v ?? '' });

/** 값과 단위: 값이 없으면 둘 다 비운다 (0 으로 쓰지 않는다) */
function valueUnit(v: string | null, unit: string): [CsvCell, CsvCell] {
  return v === null || v.trim() === '' ? [text(''), text('')] : [{ t: 'num', v }, text(unit)];
}

/** 'YYYY-MM-DD' → 'YYYY.MM.DD' (형식이 아니거나 없으면 빈 문자열) */
function dateText(v: string | null): string {
  return formatOwnDate(v) ?? '';
}

/** 열 하나하나를 이름으로 받아 13열 한 줄을 만든다 (빠진 열은 빈 텍스트) */
interface RecordParts {
  section: string;
  bsnsYear?: number;
  stlmDt?: string | null;
  eventDt?: string | null;
  name?: string | null;
  relate?: string | null;
  stockKind?: string | null;
  reportKind?: string | null;
  item?: string;
  value?: [CsvCell, CsvCell];
  note?: string | null;
  rceptNo?: string | null;
}

function record(p: RecordParts, opts: OwnershipCsvOptions): CsvCell[] {
  const [value, unit] = p.value ?? [text(''), text('')];
  return [
    text(p.section),
    p.bsnsYear === undefined ? text('') : { t: 'num', v: String(p.bsnsYear) },
    text(p.stlmDt === undefined ? '' : dateText(p.stlmDt)),
    text(p.eventDt === undefined ? '' : dateText(p.eventDt)),
    text(p.name),
    text(p.relate),
    text(p.stockKind),
    text(p.reportKind),
    text(p.item),
    value,
    unit,
    text(p.note),
    text(p.rceptNo ? opts.viewerUrl(p.rceptNo) : ''),
  ];
}

function majorRecords(dto: OwnershipFoundDTO, opts: OwnershipCsvOptions): CsvCell[][] {
  const out: CsvCell[][] = [];
  for (const p of okPeriodReports(dto, 'hyslr')) {
    for (const h of dto.holders.filter((x) => x.bsnsYear === p.bsnsYear)) {
      const base: RecordParts = {
        section: OWNERSHIP_CSV_SECTIONS.major,
        bsnsYear: p.bsnsYear,
        stlmDt: p.stlmDt,
        name: h.nm,
        relate: h.relate,
        stockKind: h.stockKnd,
        reportKind: h.isTotal ? OWNERSHIP_CSV_TOTAL_ROW : null,
        note: h.rm,
        rceptNo: p.rceptNo,
      };
      const items: Array<[string, string | null, string]> = [
        ['기초 주식 수', h.bsisCount, UNIT_SHARES],
        ['기초 지분율', h.bsisRate, UNIT_PERCENT],
        ['기말 주식 수', h.trmendCount, UNIT_SHARES],
        ['기말 지분율', h.trmendRate, UNIT_PERCENT],
      ];
      for (const [item, v, unit] of items) {
        out.push(record({ ...base, item, value: valueUnit(v, unit) }, opts));
      }
    }
  }
  return out;
}

function changeRecords(dto: OwnershipFoundDTO, opts: OwnershipCsvOptions): CsvCell[][] {
  const out: CsvCell[][] = [];
  for (const p of okPeriodReports(dto, 'hyslr_chg')) {
    for (const c of dto.changes.filter((x) => x.bsnsYear === p.bsnsYear)) {
      const base: RecordParts = {
        section: OWNERSHIP_CSV_SECTIONS.change,
        bsnsYear: p.bsnsYear,
        stlmDt: p.stlmDt,
        eventDt: c.changeOn,
        name: c.holderName,
        reportKind: c.cause,
        note: c.rm,
        rceptNo: p.rceptNo,
      };
      out.push(
        record({ ...base, item: '소유 주식 수', value: valueUnit(c.count, UNIT_SHARES) }, opts),
      );
      out.push(record({ ...base, item: '지분율', value: valueUnit(c.rate, UNIT_PERCENT) }, opts));
    }
  }
  return out;
}

function figureRecords(m: OwnershipMajorRowDTO, opts: OwnershipCsvOptions): CsvCell[][] {
  const base: RecordParts = {
    section: OWNERSHIP_CSV_SECTIONS.large,
    eventDt: m.rceptDt,
    name: m.repror,
    reportKind: m.reportTp,
    note: m.reportResn,
    rceptNo: m.rceptNo,
  };
  const items: Array<[string, string | null, string]> = [
    ['보유 주식 수', m.stkqy, UNIT_SHARES],
    ['보유 주식 수 증감', m.stkqyIrds, UNIT_SHARES],
    ['보유 비율', m.stkrt, UNIT_PERCENT],
    ['보유 비율 증감', m.stkrtIrds, UNIT_PERCENT_POINT],
  ];
  return items.map(([item, v, unit]) => record({ ...base, item, value: valueUnit(v, unit) }, opts));
}

function metaRecord(
  m: OwnershipMetaRowDTO,
  windowStart: string | null,
  opts: OwnershipCsvOptions,
): CsvCell[] {
  return record(
    {
      section: OWNERSHIP_CSV_SECTIONS.large,
      eventDt: m.rceptDt,
      name: m.flrNm,
      reportKind: m.reportNm,
      note: ownershipMetaRowLabel(m, windowStart),
      rceptNo: m.rceptNo,
    },
    opts,
  );
}

function largeRecords(dto: OwnershipFoundDTO, opts: OwnershipCsvOptions): CsvCell[][] {
  const windowStart = dto.majorStats.windowStart;
  const out: CsvCell[][] = [];
  const { entries, truncated } = ownershipTimelineEntries(dto);
  for (const e of entries) {
    if ('major' in e) out.push(...figureRecords(e.major, opts));
    else out.push(metaRecord(e.meta, windowStart, opts));
  }
  // 화면과 같은 300건 자르기를 파일에도 알린다: 구획의 마지막 줄, 비고에 화면 문구 그대로 (항목·값·출처는 비운다).
  // 데이터 줄이 있을 때만 붙인다 — 알림 줄만으로 빈 내보내기가 비어 있지 않게 되지 않는다
  if (truncated && out.length > 0) {
    out.push(
      record(
        { section: OWNERSHIP_CSV_SECTIONS.large, note: OWNERSHIP_COPY.timelineTruncated },
        opts,
      ),
    );
  }
  return out;
}

function shareRecords(dto: OwnershipFoundDTO, opts: OwnershipCsvOptions): CsvCell[][] {
  const out: CsvCell[][] = [];
  for (const p of okPeriodReports(dto, 'stock_tot')) {
    for (const s of dto.shareTotals.filter((x) => x.bsnsYear === p.bsnsYear)) {
      const base: RecordParts = {
        section: OWNERSHIP_CSV_SECTIONS.shares,
        bsnsYear: p.bsnsYear,
        stlmDt: p.stlmDt,
        name: s.se,
        rceptNo: p.rceptNo,
      };
      // 화면(ShareTotalSection) 열 순서와 이름
      const items: Array<[string, string | null]> = [
        ['발행할 주식의 총수', s.isuStockTotqy],
        ['현재까지 발행한 주식의 총수', s.nowToIsuStockTotqy],
        ['현재까지 감소한 주식의 총수', s.nowToDcrsStockTotqy],
        ['발행주식의 총수', s.istcTotqy],
        ['자기주식수', s.tesstkCo],
        ['유통주식수', s.distbStockCo],
      ];
      for (const [item, v] of items) {
        out.push(record({ ...base, item, value: valueUnit(v, UNIT_SHARES) }, opts));
      }
    }
  }
  return out;
}

/**
 * 데이터 줄의 셀 목록 (머리글 제외, 구획 순서대로). 비어 있으면 내려받을 데이터가 없다 (라우트가 404)
 */
export function ownershipCsvRecords(
  dto: OwnershipFoundDTO,
  opts: OwnershipCsvOptions,
): CsvCell[][] {
  return [
    ...majorRecords(dto, opts),
    ...changeRecords(dto, opts),
    ...largeRecords(dto, opts),
    ...shareRecords(dto, opts),
  ];
}

/**
 * 상세 DTO → CSV 문자열 (BOM + CRLF, 마지막 줄도 CRLF 로 끝난다).
 * 데이터 줄이 없으면 머리글만 있는 CSV 다
 */
export function buildOwnershipCsv(dto: OwnershipFoundDTO, opts: OwnershipCsvOptions): string {
  const lines = [
    csvLine(OWNERSHIP_CSV_HEADER.map((h) => text(h))),
    ...ownershipCsvRecords(dto, opts).map(csvLine),
  ];
  return `${CSV_BOM}${lines.join(CSV_EOL)}${CSV_EOL}`;
}

/**
 * 내려받기 파일 이름 (ASCII 만): 'ownership-{corpCode}-{YYYYMMDD}.csv'.
 * 회사 코드는 8자리 숫자, 날짜는 'YYYY-MM-DD' 형식일 때만 넣는다 (헤더 주입 불가)
 */
export function ownershipCsvFilename(corpCode: string, asOfDate: string): string {
  const parts = ['ownership'];
  if (/^[0-9]{8}$/.test(corpCode)) parts.push(corpCode);
  if (/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(asOfDate)) parts.push(asOfDate.replace(/-/g, ''));
  return `${parts.join('-')}.csv`;
}
