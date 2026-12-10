// 사업보고서 탐색 결과에서 등록할 보고서 버전을 고른다 (순수 함수, P2-M1).
// - 대상 회사의 항목 중 기본 이름(접두 제거, 공백 제거)이 '사업보고서(YYYY.MM)' 인 행만 본다.
//   [기재정정]·[첨부추가]·[첨부정정] 등 접두가 있어도 받는다. 해석되지 않는 행은 버리고 개수만 센다.
// - 사업연도별 후보는 rcept_no 최댓값 (14자리 숫자라 문자열 비교가 곧 숫자 비교)
// - 등록: (a) 가장 최근 사업연도의 후보 (D2: 최신 1건) — 이미 그 연도의 현재 버전이면 제외
//         (b) 이미 현재 버전이 있는 사업연도에서 현재보다 rcept_no 가 큰 후보 (정정, S11)
// - 현재 버전보다 rcept_no 가 작은 후보는 절대 등록하지 않는다 (되돌림 금지)
// 불변식: 여기서 고른 행은 모두 periodic_report(알림 비대상)이다. 숨은 행 승격이 알림을 만들지 않는 근거
// (src/core/ingestion/persist.ts).

import { normalizeReportName } from '../classify/normalize';
import type { DartListItem } from '../opendart/types';

const BASE_RE = /^사업보고서\((\d{4})\.(0[1-9]|1[0-2])\)$/;
const RCEPT_NO_RE = /^[0-9]{14}$/;
const SPACES_RE = /[\s 　]+/g;

/** report_nm 에서 사업연도('YYYY.MM')를 읽는다. 사업보고서가 아니거나 형식이 다르면 null */
export function parseFiscalPeriod(reportNm: string): string | null {
  const base = normalizeReportName(reportNm).base.replace(SPACES_RE, '');
  const m = BASE_RE.exec(base);
  return m ? `${m[1]}.${m[2]}` : null;
}

export interface ReportCandidate {
  item: DartListItem;
  rceptNo: string;
  fiscalPeriod: string;
}

export interface ReportSelection {
  /** 등록할 후보 (사업연도 오름차순) */
  candidates: ReportCandidate[];
  /** 대상 회사 항목 중 사업보고서 기간을 해석하지 못해 버린 수 */
  unparsed: number;
}

/**
 * @param currentByPeriod 사업연도 → 현재 버전(is_current) rcept_no
 */
export function selectReportCandidates(
  items: readonly DartListItem[],
  corpCode: string,
  currentByPeriod: ReadonlyMap<string, string>,
): ReportSelection {
  const best = new Map<string, ReportCandidate>();
  let unparsed = 0;
  for (const item of items) {
    if (typeof item.corp_code !== 'string' || item.corp_code.trim() !== corpCode) continue;
    const rceptNo = typeof item.rcept_no === 'string' ? item.rcept_no.trim() : '';
    const period = typeof item.report_nm === 'string' ? parseFiscalPeriod(item.report_nm) : null;
    if (!period || !RCEPT_NO_RE.test(rceptNo)) {
      unparsed++;
      continue;
    }
    const prev = best.get(period);
    if (!prev || rceptNo > prev.rceptNo) best.set(period, { item, rceptNo, fiscalPeriod: period });
  }

  const periods = [...best.keys()].sort();
  const latest = periods.at(-1);
  const candidates: ReportCandidate[] = [];
  for (const period of periods) {
    const cand = best.get(period)!;
    const current = currentByPeriod.get(period);
    // 현재 버전과 같거나 낮은 rcept_no 는 등록하지 않는다
    if (current !== undefined && cand.rceptNo <= current) continue;
    // 최신 사업연도이거나, 이미 현재 버전이 있는 사업연도의 정정
    if (period === latest || current !== undefined) candidates.push(cand);
  }
  return { candidates, unparsed };
}
