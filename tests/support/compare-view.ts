// 단위 테스트용 재무 비교 뷰 모델 빌더 (P3-M4: compare-csv, compare-chart 테스트 공용)
// - DB 없이 CompareDataDTO 를 조립해 buildCompareTable 로 실제 뷰 모델을 만든다 (가짜 뷰가 아니라 실제 엔진을 거친다)
import {
  buildCompareTable,
  type CompareDataDTO,
  type CompareFsDiv,
  type CompareTableView,
} from '@/lib/compare-metrics';
import { DEFAULT_COMPARE_QUERY, type CompareQueryShape } from '@/lib/compare-query';

export const CA = '00000001';
export const CB = '00000002';

export interface ViewPeriod {
  fs?: CompareFsDiv;
  currency?: string;
  periodEnd?: string | null;
  rceptNo?: string;
  /** 계정 키 → 원 단위 정확 정수 문자열 (null = 값 없음) */
  v?: Record<string, string | null>;
}

export interface ViewSpec {
  years?: number[];
  facts?: Record<string, Record<number, ViewPeriod[]>>;
  names?: Record<string, string>;
}

export function compareData(spec: ViewSpec): CompareDataDTO {
  const years = spec.years ?? [2025, 2024];
  const names: Record<string, string> = { [CA]: '가나다', [CB]: '라마바', ...spec.names };
  const periods: CompareDataDTO['periods'] = [];
  const values: CompareDataDTO['values'] = [];
  for (const [corpCode, byYear] of Object.entries(spec.facts ?? {})) {
    for (const [yearStr, list] of Object.entries(byYear)) {
      const bsnsYear = Number(yearStr);
      for (const p of list) {
        const fsDiv = p.fs ?? 'CFS';
        const rceptNo = p.rceptNo ?? `${bsnsYear + 1}0301${corpCode.slice(-6)}`;
        periods.push({
          corpCode,
          bsnsYear,
          fsDiv,
          currency: p.currency ?? 'KRW',
          periodEnd: p.periodEnd === undefined ? `${bsnsYear}-12-31` : p.periodEnd,
          rceptNo,
          sourceHref: `https://dart.example/view?r=${rceptNo}`,
          sourceKind: 'dart',
        });
        for (const [accountKey, amount] of Object.entries(p.v ?? {})) {
          values.push({ corpCode, bsnsYear, fsDiv, accountKey, accountNm: accountKey, amount });
        }
      }
    }
  }
  return {
    years,
    loading: false,
    companies: [CA, CB].map((corpCode) => ({
      corpCode,
      corpName: names[corpCode] ?? corpCode,
      stockCode: null,
      corpCls: null,
      hasData: true,
    })),
    periods,
    values,
    quickPicks: [],
  };
}

export function buildView(spec: ViewSpec, q: Partial<CompareQueryShape> = {}): CompareTableView {
  const query: CompareQueryShape = { ...DEFAULT_COMPARE_QUERY, a: CA, b: CB, ...q };
  return buildCompareTable(compareData(spec), query, []);
}
