// P3-M1 (P3-5, D4): (sj_div, account_nm) → 계정 키 — 스파이크의 32개 이름, 당기순이익(손실) ord 순위 규칙, 중복·미지 계정 처리
import { describe, expect, it } from 'vitest';
import {
  FIN_ACCOUNT_KEYS,
  FIN_ACCOUNT_SOURCE_COUNT,
  assignAccountKeys,
  baseAccountKeyOf,
  type AccountRowLike,
} from '@/core/financials/accounts';

/** P3-M0 스파이크(2025 전체 모집단)에서 확인한 32개 (sj_div, account_nm) */
const SPIKE_NAMES: Array<[string, string]> = [
  ['BS', '유동자산'],
  ['BS', '비유동자산'],
  ['BS', '자산총계'],
  ['BS', '유동부채'],
  ['BS', '비유동부채'],
  ['BS', '부채총계'],
  ['BS', '자본금'],
  ['BS', '이익잉여금'],
  ['BS', '자본총계'],
  ['BS', '예수부채'],
  ['BS', '차입부채'],
  ['BS', '당기손익-공정가치측정금융자산'],
  ['BS', '기타포괄손익-공정가치측정금융자산'],
  ['BS', '상각후원가측정금융자산'],
  ['BS', '보험계약자산'],
  ['BS', '보험계약부채'],
  ['BS', '금융부채'],
  ['BS', '파생상품자산'],
  ['BS', '파생상품부채'],
  ['IS', '매출액'],
  ['IS', '영업이익'],
  ['IS', '법인세차감전 순이익'],
  ['IS', '당기순이익(손실)'],
  ['IS', '순이자손익'],
  ['IS', '이자수익'],
  ['IS', '이자비용'],
  ['IS', '파생상품관련손익'],
  ['IS', '영업이익(손실)'],
  ['IS', '총포괄손익'],
  ['IS', '영업비용'],
  ['IS', '순수수료손익'],
  ['IS', '금융상품관련순손익'],
];

describe('baseAccountKeyOf', () => {
  it('스파이크의 32개 이름이 모두 매핑되고 매핑 수가 FIN_ACCOUNT_SOURCE_COUNT 와 같다', () => {
    expect(SPIKE_NAMES).toHaveLength(32);
    expect(FIN_ACCOUNT_SOURCE_COUNT).toBe(32);
    for (const [sj, nm] of SPIKE_NAMES) {
      expect(baseAccountKeyOf(sj, nm), `${sj}|${nm}`).toBeDefined();
    }
  });

  it('서로 다른 이름은 서로 다른 키로 매핑된다 (32개 키가 모두 유일)', () => {
    const keys = SPIKE_NAMES.map(([sj, nm]) => baseAccountKeyOf(sj, nm));
    expect(new Set(keys).size).toBe(32);
  });

  it('모든 키는 FIN_ACCOUNT_KEYS(33개)에 속하고 DB 형식 CHECK(^[a-z][a-z0-9_]{0,63}$)를 만족한다', () => {
    expect(FIN_ACCOUNT_KEYS).toHaveLength(33);
    expect(new Set(FIN_ACCOUNT_KEYS).size).toBe(33);
    for (const key of FIN_ACCOUNT_KEYS) expect(key).toMatch(/^[a-z][a-z0-9_]{0,63}$/);
    for (const [sj, nm] of SPIKE_NAMES) {
      expect(FIN_ACCOUNT_KEYS).toContain(baseAccountKeyOf(sj, nm));
    }
    // 33번째 키는 두 번째 당기순이익(손실)용 (이름 매핑은 없다)
    expect(FIN_ACCOUNT_KEYS).toContain('net_income_secondary');
  });

  it('영업이익 과 영업이익(손실) 은 서로 다른 키다 (같은 지표로 볼지는 P3-M2 읽기 모델 규칙)', () => {
    expect(baseAccountKeyOf('IS', '영업이익')).toBe('operating_income');
    expect(baseAccountKeyOf('IS', '영업이익(손실)')).toBe('operating_income_loss');
  });

  it('핵심 계정의 키 값', () => {
    expect(baseAccountKeyOf('BS', '자산총계')).toBe('total_assets');
    expect(baseAccountKeyOf('BS', '부채총계')).toBe('total_liabilities');
    expect(baseAccountKeyOf('BS', '자본총계')).toBe('total_equity');
    expect(baseAccountKeyOf('IS', '매출액')).toBe('revenue');
    expect(baseAccountKeyOf('IS', '당기순이익(손실)')).toBe('net_income');
  });

  it('모르는 이름·다른 sj_div 의 같은 이름은 undefined 다', () => {
    expect(baseAccountKeyOf('BS', '알 수 없는 계정')).toBeUndefined();
    expect(baseAccountKeyOf('IS', '자산총계')).toBeUndefined(); // 자산총계는 BS 에만 있다
    expect(baseAccountKeyOf('BS', '매출액')).toBeUndefined();
    expect(baseAccountKeyOf('CF', '영업활동현금흐름')).toBeUndefined();
    expect(baseAccountKeyOf('', '')).toBeUndefined();
  });

  it('앞뒤 공백은 무시한다', () => {
    expect(baseAccountKeyOf(' BS ', ' 자산총계 ')).toBe('total_assets');
  });
});

const row = (over: Partial<AccountRowLike> & { ord: number }): AccountRowLike => ({
  corp_code: '00000001',
  fs_div: 'CFS',
  sj_div: 'IS',
  account_nm: '당기순이익(손실)',
  ...over,
});

describe('assignAccountKeys', () => {
  it('당기순이익(손실) 두 행은 ord 가 작은 쪽이 net_income, 큰 쪽이 net_income_secondary (입력 순서와 무관)', () => {
    const rows = [row({ ord: 61 }), row({ ord: 29 })];
    const { assigned, unknown, duplicates } = assignAccountKeys(rows);
    expect(unknown).toBe(0);
    expect(duplicates).toBe(0);
    const byKey = Object.fromEntries(assigned.map((a) => [a.key, a.row.ord]));
    expect(byKey).toEqual({ net_income: 29, net_income_secondary: 61 });
  });

  it('CFS 와 OFS 는 따로 순위를 매긴다 (각자 net_income, net_income_secondary 를 받는다)', () => {
    const rows = [
      row({ ord: 29, fs_div: 'CFS' }),
      row({ ord: 30, fs_div: 'OFS' }),
      row({ ord: 61, fs_div: 'CFS' }),
      row({ ord: 62, fs_div: 'OFS' }),
    ];
    const { assigned } = assignAccountKeys(rows);
    const view = assigned.map((a) => `${a.row.fs_div}:${a.key}:${a.row.ord}`).sort();
    expect(view).toEqual([
      'CFS:net_income:29',
      'CFS:net_income_secondary:61',
      'OFS:net_income:30',
      'OFS:net_income_secondary:62',
    ]);
  });

  it('회사별로 따로 순위를 매긴다', () => {
    const rows = [
      row({ ord: 10, corp_code: '00000001' }),
      row({ ord: 20, corp_code: '00000001' }),
      row({ ord: 5, corp_code: '00000002' }),
      row({ ord: 6, corp_code: '00000002' }),
    ];
    const { assigned } = assignAccountKeys(rows);
    for (const corp of ['00000001', '00000002']) {
      const keys = assigned.filter((a) => a.row.corp_code === corp).map((a) => a.key);
      expect(keys.sort()).toEqual(['net_income', 'net_income_secondary']);
    }
  });

  it('당기순이익(손실) 세 번째 행부터는 중복으로 버린다', () => {
    const { assigned, duplicates } = assignAccountKeys([
      row({ ord: 1 }),
      row({ ord: 2 }),
      row({ ord: 3 }),
    ]);
    expect(assigned).toHaveLength(2);
    expect(duplicates).toBe(1);
  });

  it('같은 키가 또 나오면 ord 가 가장 작은 행 하나만 남긴다 (한 INSERT 의 PK 중복 방지)', () => {
    const rows = [
      row({ ord: 9, sj_div: 'BS', account_nm: '자산총계' }),
      row({ ord: 3, sj_div: 'BS', account_nm: '자산총계' }),
    ];
    const { assigned, duplicates } = assignAccountKeys(rows);
    expect(assigned).toHaveLength(1);
    expect(assigned[0]!.row.ord).toBe(3);
    expect(assigned[0]!.key).toBe('total_assets');
    expect(duplicates).toBe(1);
  });

  it('결과의 (corp_code, fs_div, key) 는 모두 유일하다', () => {
    const rows: AccountRowLike[] = [];
    let ord = 0;
    for (const corp of ['00000001', '00000002']) {
      for (const fs of ['CFS', 'OFS']) {
        for (const [sj, nm] of SPIKE_NAMES) {
          rows.push({ corp_code: corp, fs_div: fs, sj_div: sj, account_nm: nm, ord: ord++ });
          // 모든 계정을 두 번씩 넣어 중복 처리를 확인한다
          rows.push({ corp_code: corp, fs_div: fs, sj_div: sj, account_nm: nm, ord: ord++ });
        }
      }
    }
    const { assigned } = assignAccountKeys(rows);
    const ids = assigned.map((a) => `${a.row.corp_code}|${a.row.fs_div}|${a.key}`);
    expect(new Set(ids).size).toBe(ids.length);
    // 회사 2 × 기준 2 × (32개 이름 중 당기순이익(손실)은 두 키로 → 33개 키)
    expect(assigned).toHaveLength(2 * 2 * 33);
  });

  it('모르는 계정명 행은 버리고 개수만 센다 (키를 만들지 않는다)', () => {
    const { assigned, unknown } = assignAccountKeys([
      row({ ord: 1, sj_div: 'BS', account_nm: '유동자산' }),
      row({ ord: 2, sj_div: 'BS', account_nm: '알 수 없는 계정 A' }),
      row({ ord: 3, sj_div: 'IS', account_nm: '알 수 없는 계정 B' }),
    ]);
    expect(unknown).toBe(2);
    expect(assigned.map((a) => a.key)).toEqual(['current_assets']);
  });

  it('빈 입력은 빈 결과', () => {
    expect(assignAccountKeys([])).toEqual({ assigned: [], unknown: 0, duplicates: 0 });
  });
});
