// P2-M3-7 (D7): 답변 문장 숫자 검사 — 정규형 비교, 문장은 버리지 않고 경고만 단다
import { describe, expect, it } from 'vitest';
import { canonicalNumber, extractNumbers, numberWarning } from '@/core/qa/numbers';

describe('canonicalNumber', () => {
  it.each([
    ['1,234', '1234'],
    ['1234', '1234'],
    ['0012', '12'],
    ['0', '0'],
    ['000', '0'],
    ['12.50', '12.5'],
    ['12.0', '12'],
    ['0.50', '0.5'],
    ['0.0', '0'],
    ['35,000,016,135', '35000016135'],
  ])('%s → %s', (raw, expected) => {
    expect(canonicalNumber(raw)).toBe(expected);
  });
});

describe('extractNumbers', () => {
  it('쉼표 구분 숫자·소수·단위가 붙은 숫자를 정규형으로 등장 순서대로 뽑는다', () => {
    expect(extractNumbers('매출 35,000억 원, 영업이익률 12.50%, 직원 1,234명')).toEqual([
      '35000',
      '12.5',
      '1234',
    ]);
  });

  it('전각 숫자는 NFKC 로 반각이 되어 뽑힌다', () => {
    // 전각 쉼표(，)도 NFKC 로 ',' 가 되어 천 단위 구분으로 처리된다
    expect(extractNumbers('매출 １２，３４５원')).toEqual(['12345']);
    expect(extractNumbers('매출 １２３４원')).toEqual(['1234']);
  });

  it('숫자가 없으면 빈 배열', () => {
    expect(extractNumbers('숫자가 없는 문장입니다')).toEqual([]);
  });
});

describe('numberWarning', () => {
  it('"약 35,000억 원" 과 인용 "35,000,016,135원" 은 경고 (단위 환산은 일치로 보지 않는다)', () => {
    expect(numberWarning('약 35,000억 원', ['35,000,016,135원'])).toBe(true);
  });

  it('쉼표 유무만 다르면 경고 없음 (1,234 vs 1234)', () => {
    expect(numberWarning('직원은 1,234명', ['임직원 1234명'])).toBe(false);
    expect(numberWarning('직원은 1234명', ['임직원 1,234명'])).toBe(false);
  });

  it('소수부 끝 0 만 다르면 경고 없음 (12.50% vs 12.5)', () => {
    expect(numberWarning('비중은 12.50%', ['비중 12.5%'])).toBe(false);
    expect(numberWarning('비중은 12.5%', ['비중 12.50%'])).toBe(false);
  });

  it('전각 숫자도 같은 숫자로 본다', () => {
    expect(numberWarning('매출은 １２３４원', ['매출 1234원'])).toBe(false);
    expect(numberWarning('매출은 1234원', ['매출 １２３４원'])).toBe(false);
  });

  it('숫자가 없는 문장은 경고 없음 (인용에 숫자가 있어도)', () => {
    expect(numberWarning('매출이 증가했다', ['매출 1,000원'])).toBe(false);
  });

  it('문장의 숫자가 인용 합집합에 모두 있으면 경고 없음 (여러 인용에 나뉘어도)', () => {
    expect(numberWarning('매출 100원, 이익 20원', ['매출 100원', '영업이익 20원'])).toBe(false);
  });

  it('문장의 숫자 하나라도 인용에 없으면 경고', () => {
    expect(numberWarning('매출 100원, 이익 21원', ['매출 100원', '영업이익 20원'])).toBe(true);
  });

  it('인용에만 숫자가 더 있는 것은 괜찮다 (문장 숫자가 부분집합)', () => {
    expect(numberWarning('매출 100원', ['매출 100원, 이익 20원'])).toBe(false);
  });

  it('연도·개수도 같은 규칙이다 (보수적): 문장의 2025 가 인용에 없으면 경고', () => {
    expect(numberWarning('2025년 매출', ['2024년 매출'])).toBe(true);
    expect(numberWarning('2025년 매출', ['2025년 매출'])).toBe(false);
  });

  it('인용이 없으면(빈 목록) 숫자가 있는 문장은 경고, 없는 문장은 경고 없음', () => {
    expect(numberWarning('매출 100원', [])).toBe(true);
    expect(numberWarning('매출 증가', [])).toBe(false);
  });

  it('앞자리 0 은 제거해 비교한다 (0012 vs 12)', () => {
    expect(numberWarning('12건', ['접수 0012건'])).toBe(false);
  });
});

// D7 사용성 개선 (수정 사이클 1): 한국어 큰 단위 합성 수와 연도 맥락
describe('numberWarning — 한국어 큰 단위 합성 수 (라이브 Q1)', () => {
  const ctx = { question: '주요 제품별 매출 비중은 어떻게 되나요?', fiscalYear: '2025' };
  // 라이브 점검 Q1: 모델이 억원 표 값을 조·억 로 풀어쓴 정상 답변 4개 (인용 구절 그대로)
  const live: Array<[string, string]> = [
    [
      '2025년 DX 부문의 매출액은 187조 9,673억원으로 전체 매출액의 56.3%를 차지합니다.',
      'DX 부문 | TV, 모니터, 냉장고, 세탁기, 에어컨,스마트폰, 네트워크시스템, PC 등 | 1,879,673 | 56.3%',
    ],
    [
      '2025년 DS 부문의 매출액은 130조 1,282억원으로 전체 매출액의 39%를 차지합니다.',
      'DS 부문 | DRAM, NAND Flash, 모바일AP 등 | 1,301,282 | 39.0%',
    ],
    [
      '2025년 SDC의 매출액은 29조 8,417억원으로 전체 매출액의 8.9%를 차지합니다.',
      'SDC | 스마트폰용 OLED패널 등 | 298,417 | 8.9%',
    ],
    [
      '2025년 Harman의 매출액은 15조 7,833억원으로 전체 매출액의 4.7%를 차지합니다.',
      'Harman | 디지털 콕핏, 카오디오, 포터블 스피커 등 | 157,833 | 4.7%',
    ],
  ];

  it.each(live)('라이브 Q1 문장은 경고 없음: %s', (statement, quote) => {
    expect(numberWarning(statement, [quote], ctx)).toBe(false);
  });

  it('연도 맥락(질문·사업연도)이 없으면 라이브 Q1 문장은 연도 2025 때문에 여전히 경고다', () => {
    expect(numberWarning(live[1]![0], [live[1]![1]])).toBe(true);
  });

  it('"약 35,000억 원" 과 "35,000,016,135원" 은 맥락이 있어도 여전히 경고다', () => {
    expect(numberWarning('약 35,000억 원', ['35,000,016,135원'])).toBe(true);
    expect(numberWarning('약 35,000억 원', ['35,000,016,135원'], ctx)).toBe(true);
  });

  it('조·억 합성 ↔ 억 단위 표 값 (1,879,673억원 vs 187조 9,673억원)', () => {
    expect(numberWarning('매출은 1,879,673억원', ['매출 187조 9,673억원'])).toBe(false);
    expect(numberWarning('매출은 187조 9,673억원', ['매출 1,879,673억원'])).toBe(false);
  });

  it('조·억 합성 ↔ 백만 단위 표 값 (130조 1,282억원 vs 130,128,200)', () => {
    expect(numberWarning('매출은 130조 1,282억원', ['매출 130,128,200'])).toBe(false);
  });

  it('값이 다르면 경고 (130조 1,283억원 vs 1,301,282)', () => {
    expect(numberWarning('매출은 130조 1,283억원', ['매출 1,301,282'])).toBe(true);
  });

  it('소수 조 단위 (1.5조원 vs 15,000 억)', () => {
    expect(numberWarning('매출은 1.5조원', ['매출 15,000'])).toBe(false);
    expect(numberWarning('매출은 1.5조원', ['매출 15,001'])).toBe(true);
  });

  it('조·억·만 세 단위가 이어진 합성 (1조 2,000억 5,000만)', () => {
    // 1조 2,000억 5,000만 = 1,200,050,000,000 → 백만 단위 1,200,050
    expect(numberWarning('1조 2,000억 5,000만원', ['금액 1,200,050'])).toBe(false);
    expect(numberWarning('1조 2,000억 5,000만원', ['금액 1,200,051'])).toBe(true);
  });

  it('단위 사이 공백 1개 허용 (130 조 1,282 억)', () => {
    expect(numberWarning('130 조 1,282 억원', ['매출 1,301,282'])).toBe(false);
  });

  it('합성이 아닌 조각 숫자가 모두 인용에 있으면 종전처럼 통과다', () => {
    expect(numberWarning('130조 1,282억원', ['130조 1,282억원'])).toBe(false);
  });

  it('합성 수 옆의 다른 숫자(비율)도 인용에 없으면 경고다', () => {
    expect(numberWarning('130조 1,282억원, 비중 40%', ['매출 1,301,282 | 39.0%'])).toBe(true);
  });

  it('인용이 없으면 합성 수 문장도 경고다', () => {
    expect(numberWarning('130조 1,282억원', [], ctx)).toBe(true);
  });
});

describe('numberWarning — 연도 맥락', () => {
  it('연도가 인용에 없어도 보고서 사업연도(fiscalYear)와 같으면 통과다', () => {
    expect(numberWarning('2025년 매출 100', ['매출 100'], { fiscalYear: '2025' })).toBe(false);
  });

  it('연도가 인용에 없어도 질문에 있으면 통과다', () => {
    expect(
      numberWarning('2024년 매출 100', ['매출 100'], {
        question: '2024년 매출은?',
        fiscalYear: '2025',
      }),
    ).toBe(false);
  });

  it('질문에도 사업연도에도 인용에도 없는 연도는 경고다', () => {
    expect(
      numberWarning('2024년 매출 100', ['매출 100'], {
        question: '매출은?',
        fiscalYear: '2025',
      }),
    ).toBe(true);
  });

  it('맥락이 없으면 연도 규칙은 종전처럼 인용만 본다 (2025 vs 2024 → 경고)', () => {
    expect(numberWarning('2025년 매출', ['2024년 매출'])).toBe(true);
    expect(numberWarning('2025년 매출', ['2024년 매출'], {})).toBe(true);
    expect(
      numberWarning('2025년 매출', ['2024년 매출'], { question: null, fiscalYear: null }),
    ).toBe(true);
  });

  it('FY 접두 연도도 연도로 본다 (FY2025)', () => {
    expect(numberWarning('FY2025 매출 100', ['매출 100'], { fiscalYear: '2025' })).toBe(false);
    expect(numberWarning('FY2025 매출 100', ['매출 100'], { fiscalYear: '2024' })).toBe(true);
  });

  it('년도·사업연도·회계연도 표기도 연도로 본다', () => {
    expect(numberWarning('2025년도 매출 100', ['매출 100'], { fiscalYear: '2025' })).toBe(false);
    expect(numberWarning('2025 사업연도 매출 100', ['매출 100'], { fiscalYear: '2025' })).toBe(
      false,
    );
    expect(numberWarning('2025 회계연도 매출 100', ['매출 100'], { fiscalYear: '2025' })).toBe(
      false,
    );
  });

  it('년·FY 표기가 없는 4자리 숫자(2025)는 연도가 아니므로 사업연도로 면제하지 않는다', () => {
    expect(numberWarning('2025 매출 100', ['매출 100'], { fiscalYear: '2025' })).toBe(true);
  });

  it('긴 숫자의 일부(12025년)나 소수·쉼표 뒤 숫자는 연도로 보지 않는다', () => {
    expect(numberWarning('12025년 매출', ['매출'], { fiscalYear: '2025' })).toBe(true);
    expect(numberWarning('1,2025년 매출', ['매출'], { fiscalYear: '2025' })).toBe(true);
  });

  it('연도가 아닌 숫자는 사업연도와 같아도 면제되지 않는다 (개수 2025명)', () => {
    expect(numberWarning('직원은 2025명', ['직원 100명'], { fiscalYear: '2025' })).toBe(true);
  });
});

describe('numberWarning — 인용 쪽 단위 환산은 일반 숫자를 통과시키지 않는다 (R2-1)', () => {
  it('직원 수 500명은 인용의 5억원(백만 단위 500 환산)으로 통과하지 않는다', () => {
    expect(numberWarning('직원 수는 500명입니다.', ['매출액은 5억원입니다'])).toBe(true);
  });

  it('50,000명은 인용의 5억원(만 단위 50,000 환산)으로 통과하지 않는다', () => {
    expect(numberWarning('직원 수는 50,000명입니다.', ['매출액은 5억원입니다'])).toBe(true);
  });

  it('10개는 인용의 1만명(천 단위 10 환산)으로 통과하지 않는다', () => {
    expect(numberWarning('자회사는 10개입니다.', ['임직원 1만명 규모'])).toBe(true);
  });

  it('맥락(질문·사업연도)이 있어도 일반 숫자는 마찬가지로 경고다', () => {
    const ctx = { question: '직원 수는?', fiscalYear: '2025' };
    expect(numberWarning('직원 수는 500명입니다.', ['매출액은 5억원입니다'], ctx)).toBe(true);
  });

  it('일반 숫자가 인용에 그대로 있으면 통과다 (종전 규칙)', () => {
    expect(numberWarning('직원 수는 500명입니다.', ['임직원 500명 규모'])).toBe(false);
  });

  it('합성 수 문장은 인용 조각과 인용 환산값의 합집합으로 비교한다: 5억원 ↔ 500 (백만 단위 표 값)', () => {
    expect(numberWarning('매출은 5억원입니다.', ['500'])).toBe(false);
  });

  it('합성 수 문장 ↔ 인용의 합성 환산: 1조 2,000억원 ↔ 1.2조원', () => {
    expect(numberWarning('매출은 1조 2,000억원', ['1.2조원'])).toBe(false);
  });

  it('합성 수 문장이 인용 환산값과도 다르면 경고다 (5억원 vs 501)', () => {
    expect(numberWarning('매출은 5억원입니다.', ['501'])).toBe(true);
  });

  it('고정 Q1 회귀: "약 35,000억 원" 은 35,000,016,135원 인용에 여전히 경고다', () => {
    expect(numberWarning('약 35,000억 원', ['35,000,016,135원'])).toBe(true);
  });
});

describe('numberWarning — 억/조/만 합성 수 사이의 단위 혼용 금지 (R3-1)', () => {
  it('500억원은 인용의 5억원과 100배 차이이므로 경고다', () => {
    expect(numberWarning('매출액은 500억원입니다.', ['매출액은 5억원입니다'])).toBe(true);
  });

  it('5억원은 인용의 500억원과 100배 차이이므로 경고다', () => {
    expect(numberWarning('매출액은 5억원입니다.', ['매출액은 500억원입니다'])).toBe(true);
  });

  it('50억원은 인용의 5,000만원과 100배 차이이므로 경고다', () => {
    expect(numberWarning('매출액은 50억원입니다.', ['매출액은 5,000만원'])).toBe(true);
  });

  it('50억원은 인용의 5억원과 10배 차이이므로 경고다', () => {
    expect(numberWarning('매출액은 50억원입니다.', ['매출액은 5억원'])).toBe(true);
  });

  it('같은 금액이 단위만 다르면 통과다: 5,000만원 ↔ 5,000만원 / 50억원 ↔ 50억원', () => {
    expect(numberWarning('매출액은 5,000만원입니다.', ['매출액은 5,000만원'])).toBe(false);
    expect(numberWarning('매출액은 50억원입니다.', ['매출액은 50억원'])).toBe(false);
  });

  it('187조 9,673억원 ↔ 인용 1,879,673억 은 정확한 값이 같으므로 통과다', () => {
    expect(numberWarning('187조 9,673억원', ['1,879,673억'])).toBe(false);
  });

  it('1조 2,000억원 ↔ 인용 1.2조원 은 정확한 값이 같으므로 통과다 (유지)', () => {
    expect(numberWarning('1조 2,000억원', ['1.2조원'])).toBe(false);
  });

  it('표 단위 일치는 유지된다: 5억원 ↔ 500, 130조 1,282억원 ↔ 1,301,282', () => {
    expect(numberWarning('매출액은 5억원입니다.', ['500'])).toBe(false);
    expect(numberWarning('130조 1,282억원', ['1,301,282'])).toBe(false);
  });

  it('인용 합성 수의 일부만 말하면 경고다: 1,282억원 vs 130조 1,282억원', () => {
    expect(numberWarning('1,282억원', ['130조 1,282억원'])).toBe(true);
  });
});
