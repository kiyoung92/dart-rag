// 재무 비교 CSV 내려받기 (브라우저·서버 공용, isomorphic, 순수 함수, P3-M4 D10/P3-20/S12).
//
// 형식 (사용자 결정 1·2·4)
//   - 세로형(long): 값 하나가 한 줄. 머리글은 COMPARE_CSV_HEADER
//   - 행 순서: 화면을 읽는 순서. 고정 21행(COMPARE_ROWS) 순서대로, 각 행 안에서는 표의 열 순서
//     (연도 최신 순, 회사 A, 회사 B, 최신 연도의 차이 열)
//   - 금액: 화면 단위와 관계없이 보고 통화의 정확한 정수 (KRW 면 원). 비율·증감률: 화면과 같은 소수 첫째 자리
//   - 전환 라벨·'—' 셀: 값은 비우고 비고에 사유
//   - 출처: DART 원문 뷰어 절대 URL (저장된 공시의 '/filings/...' 상대 경로는 쓰지 않는다)
//   - corp_code·rcept_no 열은 두지 않는다 (엑셀이 앞자리 0 을 지우고 14자리를 지수로 바꾼다. URL 에 rcept_no 가 있다)
//
// 인코딩: UTF-8 BOM + CRLF 줄바꿈 + RFC 4180 따옴표 규칙
// 수식 주입 방지 (P3-20): 텍스트 셀의 첫 글자가 = + - @ TAB(U+0009) CR(U+000D) 이면 앞에 ' 를 붙인다.
//   숫자 셀은 NUMBER_RE 를 만족할 때만 그대로 쓰고(음수 포함, 접두어 없음), 아니면 텍스트로 낮춰 같은 규칙을 적용한다.
//
// 서버 모듈을 import 하지 않는다. Number 변환을 쓰지 않는다 (금액은 문자열 그대로).

import {
  COMPARE_DIFF_LABEL,
  COMPARE_REASON_LABELS,
  COMPARE_SLOT_LABELS,
  type CompareCell,
  type CompareColumn,
  type CompareCompanyColumn,
  type CompareRowView,
  type CompareTableView,
} from './compare-metrics';
import {
  DEFAULT_COMPARE_BASIS,
  isCompareBasis,
  isCorpCode,
  type CompareQueryShape,
} from './compare-query';

/** CSV 셀: 숫자(그대로 출력) 또는 텍스트(수식 주입 방지 후 출력) */
export type CsvCell = { t: 'num'; v: string } | { t: 'text'; v: string };

/** UTF-8 BOM (엑셀이 한글을 UTF-8 로 읽게 한다) */
export const CSV_BOM = '﻿';
/** 줄바꿈 (RFC 4180) */
export const CSV_EOL = '\r\n';

/** 머리글 (12열) */
export const COMPARE_CSV_HEADER = [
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
] as const;

/** 숫자 셀로 그대로 쓸 수 있는 형식 (부호 허용, 앞자리 0 금지, 소수 허용) */
const NUMBER_RE = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/;

/** 수식으로 해석될 수 있는 첫 글자 (P3-20 그대로: = + - @ TAB CR) */
const FORMULA_LEAD = new Set(['=', '+', '-', '@', '\t', '\r']);

/** RFC 4180: " , CR LF 중 하나라도 있으면 큰따옴표로 감싸고 안의 " 는 두 번 쓴다 */
function quoteCsv(field: string): string {
  return /[",\r\n]/.test(field) ? `"${field.replace(/"/g, '""')}"` : field;
}

/**
 * 텍스트 셀 → CSV 필드. 첫 글자가 = + - @ TAB CR 이면 ' 를 앞에 붙인 뒤 RFC 4180 따옴표 규칙을 적용한다.
 * 예: '=1+1' → "'=1+1", 'a,b' → '"a,b"', '-x' → "'-x"
 */
export function escapeCsvText(value: string): string {
  const first = value.charAt(0);
  const safe = FORMULA_LEAD.has(first) ? `'${value}` : value;
  return quoteCsv(safe);
}

/** 셀 하나 → CSV 필드. 형식이 맞지 않는 숫자는 텍스트로 낮춘다 (방어) */
export function csvField(cell: CsvCell): string {
  if (cell.t === 'num' && NUMBER_RE.test(cell.v)) return cell.v;
  return escapeCsvText(cell.v);
}

/** 셀 목록 → CSV 한 줄 (줄바꿈 제외) */
export function csvLine(cells: readonly CsvCell[]): string {
  return cells.map(csvField).join(',');
}

const text = (v: string | null | undefined): CsvCell => ({ t: 'text', v: v ?? '' });
const num = (v: string): CsvCell => ({ t: 'num', v });

/** 'YYYY.MM.DD 결산' → 'YYYY.MM.DD' (없으면 빈 문자열) */
function periodEndOf(col: CompareCompanyColumn): string {
  return col.periodEndLabel ? col.periodEndLabel.replace(/ 결산$/, '') : '';
}

/** 값 셀의 단위 (금액은 보고 통화: KRW 면 '원', 아니면 통화 코드) */
function unitOf(cell: CompareCell & { kind: 'value' }, currency: string | null): string {
  switch (cell.measure) {
    case 'amount':
      return currency === null || currency === 'KRW' ? '원' : currency;
    case 'percent':
      return '%';
    case 'percent_point':
      return '%p';
  }
}

/** 셀 → [값, 단위, 비고] */
function valueParts(cell: CompareCell, currency: string | null): [CsvCell, CsvCell, CsvCell] {
  switch (cell.kind) {
    case 'value':
      return [num(cell.exact), text(unitOf(cell, currency)), text('')];
    case 'transition':
      return [text(''), text(''), text(cell.text)];
    case 'empty':
      return [text(''), text(''), text(COMPARE_REASON_LABELS[cell.reason].full)];
  }
}

export interface CompareCsvOptions {
  /** 접수번호 → DART 원문 뷰어 절대 URL (dartViewerUrl(env.DART_VIEWER_URL_TEMPLATE, rceptNo)) */
  viewerUrl: (rceptNo: string) => string;
}

/** 열 하나 + 행 하나 → CSV 데이터 한 줄의 셀 */
function rowCells(
  row: CompareRowView,
  col: CompareColumn,
  cell: CompareCell,
  latest: { a: CompareCompanyColumn | null; b: CompareCompanyColumn | null },
  opts: CompareCsvOptions,
): CsvCell[] {
  if (col.kind === 'company') {
    return [
      num(String(col.year)),
      text(COMPARE_SLOT_LABELS[col.slot]),
      text(col.corpName),
      text(col.basisLabel),
      text(periodEndOf(col)),
      text(col.currency),
      text(row.groupLabel),
      text(row.label),
      ...valueParts(cell, col.currency),
      text(col.source ? opts.viewerUrl(col.source.rceptNo) : ''),
    ];
  }
  // 차이 열: 값이 있으면 두 열이 같은 기준·원화 (U6)
  const { a, b } = latest;
  const same = <T>(x: T | null | undefined, y: T | null | undefined): T | null =>
    x !== null && x !== undefined && x === y ? x : null;
  return [
    num(String(col.year)),
    text(COMPARE_DIFF_LABEL),
    text(a && b ? `${a.corpName} − ${b.corpName}` : ''),
    text(same(a?.basisLabel, b?.basisLabel)),
    text(''),
    text(cell.kind === 'value' ? 'KRW' : ''),
    text(row.groupLabel),
    text(row.label),
    ...valueParts(cell, 'KRW'),
    text(''),
  ];
}

/**
 * 표 뷰 모델 → CSV 문자열 (BOM + CRLF, 마지막 줄도 CRLF 로 끝난다).
 * 화면 셀과 같은 정확값(CompareCell.exact)을 쓰므로 화면과 CSV 의 값 출처가 하나다.
 */
export function buildCompareCsv(view: CompareTableView, opts: CompareCsvOptions): string {
  const lines: string[] = [csvLine(COMPARE_CSV_HEADER.map((h) => text(h)))];
  const companyCols = view.columns.filter((c): c is CompareCompanyColumn => c.kind === 'company');
  const latestYear = view.years[0];
  const latest = {
    a: companyCols.find((c) => c.year === latestYear && c.slot === 'a') ?? null,
    b: companyCols.find((c) => c.year === latestYear && c.slot === 'b') ?? null,
  };
  for (const row of view.rows) {
    view.columns.forEach((col, i) => {
      const cell = row.cells[i];
      if (!cell) return;
      lines.push(csvLine(rowCells(row, col, cell, latest, opts)));
    });
  }
  return `${CSV_BOM}${lines.join(CSV_EOL)}${CSV_EOL}`;
}

/**
 * 내려받기 파일 이름 (ASCII 만, 사용자 결정 4): 'compare-{a}[-{b}]-{basis}.csv'.
 * 회사 코드는 8자리 숫자만, basis 는 허용 값만 쓴다 (헤더 주입 불가)
 */
export function compareCsvFilename(query: Partial<CompareQueryShape>): string {
  const codes = [query.a, query.b].filter(isCorpCode).filter((c, i, all) => all.indexOf(c) === i);
  const basis = isCompareBasis(query.basis) ? query.basis : DEFAULT_COMPARE_BASIS;
  return `compare-${[...codes, basis].join('-')}.csv`;
}
