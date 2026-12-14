// 주요계정 고정 집합 (P3-M1, D4). fnlttMultiAcnt.json 의 (sj_div, account_nm) → 계정 키.
// - 목록은 P3-M0 스파이크(2025 전체 모집단)에서 확인한 32개 이름이다 (BS 19 + IS 13).
// - '당기순이익(손실)' 은 같은 회사·기준(fs_div)에 ord 2개로 두 번 온다. ord 가 작은 행을 net_income,
//   큰 행을 net_income_secondary 로 둘 다 저장한다 (어느 쪽을 비교에 쓸지는 P3-M2 가 정한다).
// - '영업이익' 과 '영업이익(손실)' 은 다른 이름이므로 다른 키다 (같은 지표로 볼지는 읽기 모델 규칙).
// - 모르는 이름은 버리고 개수만 센다 (로그에 이름을 남기지 않는다, P3-23).
// - DB 는 키 형식만 검사하므로(fin_key_account_key_chk) 키를 추가해도 마이그레이션이 필요 없다.
// 워커 전용 (웹은 src/core/financials 를 import 하지 않는다, ESLint 경계).

/** 계정 키 (33개). 형식은 ^[a-z][a-z0-9_]{0,63}$ */
export const FIN_ACCOUNT_KEYS = [
  // 재무상태표 (BS)
  'current_assets',
  'non_current_assets',
  'total_assets',
  'current_liabilities',
  'non_current_liabilities',
  'total_liabilities',
  'capital_stock',
  'retained_earnings',
  'total_equity',
  'deposit_liabilities',
  'borrowings',
  'fvtpl_financial_assets',
  'fvoci_financial_assets',
  'amortized_cost_financial_assets',
  'insurance_contract_assets',
  'insurance_contract_liabilities',
  'financial_liabilities',
  'derivative_assets',
  'derivative_liabilities',
  // 손익계산서 (IS)
  'revenue',
  'operating_income',
  'income_before_tax',
  'net_income',
  'net_income_secondary',
  'net_interest_income',
  'interest_income',
  'interest_expense',
  'derivative_gains_losses',
  'operating_income_loss',
  'total_comprehensive_income',
  'operating_expenses',
  'net_fee_income',
  'net_financial_instrument_gains',
] as const;
export type FinAccountKey = (typeof FIN_ACCOUNT_KEYS)[number];

/** (sj_div, account_nm) → 기본 키. net_income 은 ord 순위로 net_income_secondary 가 될 수 있다 */
const ACCOUNT_MAP: ReadonlyMap<string, FinAccountKey> = new Map<string, FinAccountKey>([
  ['BS|유동자산', 'current_assets'],
  ['BS|비유동자산', 'non_current_assets'],
  ['BS|자산총계', 'total_assets'],
  ['BS|유동부채', 'current_liabilities'],
  ['BS|비유동부채', 'non_current_liabilities'],
  ['BS|부채총계', 'total_liabilities'],
  ['BS|자본금', 'capital_stock'],
  ['BS|이익잉여금', 'retained_earnings'],
  ['BS|자본총계', 'total_equity'],
  ['BS|예수부채', 'deposit_liabilities'],
  ['BS|차입부채', 'borrowings'],
  ['BS|당기손익-공정가치측정금융자산', 'fvtpl_financial_assets'],
  ['BS|기타포괄손익-공정가치측정금융자산', 'fvoci_financial_assets'],
  ['BS|상각후원가측정금융자산', 'amortized_cost_financial_assets'],
  ['BS|보험계약자산', 'insurance_contract_assets'],
  ['BS|보험계약부채', 'insurance_contract_liabilities'],
  ['BS|금융부채', 'financial_liabilities'],
  ['BS|파생상품자산', 'derivative_assets'],
  ['BS|파생상품부채', 'derivative_liabilities'],
  ['IS|매출액', 'revenue'],
  ['IS|영업이익', 'operating_income'],
  ['IS|법인세차감전 순이익', 'income_before_tax'],
  ['IS|당기순이익(손실)', 'net_income'],
  ['IS|순이자손익', 'net_interest_income'],
  ['IS|이자수익', 'interest_income'],
  ['IS|이자비용', 'interest_expense'],
  ['IS|파생상품관련손익', 'derivative_gains_losses'],
  ['IS|영업이익(손실)', 'operating_income_loss'],
  ['IS|총포괄손익', 'total_comprehensive_income'],
  ['IS|영업비용', 'operating_expenses'],
  ['IS|순수수료손익', 'net_fee_income'],
  ['IS|금융상품관련순손익', 'net_financial_instrument_gains'],
]);

/** 매핑되는 원문 계정 수 (스파이크의 32개 이름) */
export const FIN_ACCOUNT_SOURCE_COUNT = ACCOUNT_MAP.size;

/**
 * (sj_div, account_nm) 의 기본 계정 키. 모르는 이름이면 undefined.
 * '당기순이익(손실)' 은 항상 net_income 을 돌려준다 (두 번째 행 구분은 assignAccountKeys 가 한다)
 */
export function baseAccountKeyOf(sjDiv: string, accountNm: string): FinAccountKey | undefined {
  return ACCOUNT_MAP.get(`${sjDiv.trim()}|${accountNm.trim()}`);
}

/** 키 부여에 필요한 행 필드 */
export interface AccountRowLike {
  corp_code: string;
  fs_div: string;
  sj_div: string;
  account_nm: string;
  /** 정렬 순서 (0 이상 정수) */
  ord: number;
}

export interface AssignedAccount<T> {
  row: T;
  key: FinAccountKey;
}

export interface AssignAccountsResult<T> {
  /** (corp_code, fs_div, key) 가 서로 다른 행만 */
  assigned: AssignedAccount<T>[];
  /** 모르는 계정명 행 수 */
  unknown: number;
  /** 같은 키가 두 번 이상 나와 버린 행 수 (ord 가 가장 작은 행만 남긴다) */
  duplicates: number;
}

/**
 * 행마다 계정 키를 붙인다. 회사·기준(corp_code, fs_div)별로 ord 오름차순으로 처리한다.
 * - '당기순이익(손실)': 그 회사·기준 안에서 첫 번째(ord 최소) → net_income, 두 번째 → net_income_secondary,
 *   세 번째부터는 중복으로 버린다.
 * - 그 밖에 같은 키가 또 나오면 ord 가 가장 작은 행만 남긴다 (한 INSERT 가 같은 PK 를 두 번 쓰면 실패하므로 필수).
 */
export function assignAccountKeys<T extends AccountRowLike>(
  rows: readonly T[],
): AssignAccountsResult<T> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const g = `${row.corp_code}|${row.fs_div}`;
    const list = groups.get(g);
    if (list) list.push(row);
    else groups.set(g, [row]);
  }
  const assigned: AssignedAccount<T>[] = [];
  let unknown = 0;
  let duplicates = 0;
  for (const list of groups.values()) {
    const sorted = [...list].sort((a, b) => a.ord - b.ord);
    const used = new Set<FinAccountKey>();
    let netIncomeSeen = 0;
    for (const row of sorted) {
      const base = baseAccountKeyOf(row.sj_div, row.account_nm);
      if (base === undefined) {
        unknown++;
        continue;
      }
      let key: FinAccountKey = base;
      if (base === 'net_income') {
        netIncomeSeen++;
        if (netIncomeSeen === 2) key = 'net_income_secondary';
        else if (netIncomeSeen > 2) {
          duplicates++;
          continue;
        }
      }
      if (used.has(key)) {
        duplicates++;
        continue;
      }
      used.add(key);
      assigned.push({ row, key });
    }
  }
  return { assigned, unknown, duplicates };
}
