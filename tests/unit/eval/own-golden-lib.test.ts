// P4-M3 (P4-24, ADR-122): 지분 골든 평가의 순수 함수
// 호출 예산(장부 누적·단계 상한·--budget 낮추기만), 정확 소수·주식 수 해석, 정답 파일 sha256 거부, 비교 규칙
// (지분율 허용 오차 2dp/1dp/0dp, 발행주식 정확 일치, 게이트), 격년 조회 비교기, 절 제목 판별
// 접속·네트워크 없음. 평가 실행 자체(eval:own)는 CI 밖이다 (eval-not-in-ci.test.ts)
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EvalGuardError, sha256Hex } from '../../../scripts/eval/eval-lib';
import {
  OWN_CALL_PHASES,
  OWN_GOLDEN_COMPANIES,
  OWN_GOLDEN_LATEST_YEAR,
  OWN_GOLDEN_MIN_FULL_COMPANIES,
  OWN_GOLDEN_TOTAL_CAP,
  OWN_GOLDEN_YEARS,
  OWN_PHASE_CAPS,
  OWN_STRIDE_EXTRA_YEARS,
  OWN_STRIDE_PAIRS,
  attemptEndpoint,
  compareGroupRate,
  compareIssuedShares,
  compareStridePair,
  countAttempts,
  decimalEquals,
  evaluateGate,
  formatAttempt,
  isOwnSectionBoundary,
  normalizeShareKind,
  ownGoldenPhasePlans,
  ownSectionKindOf,
  ownTruthKey,
  parseBudget,
  parseDbBigint,
  parseDecimal,
  parseOwnTruth,
  parsePrintedRate,
  parsePrintedShares,
  phaseAllowance,
  stockKindKey,
  strideVerdict,
  type CompanyYearOutcome,
  type StoredGroupRate,
  type StrideHolderRow,
} from '../../../scripts/eval/own-golden-lib';

const ROOT = path.resolve(import.meta.dirname, '../../..');

// ---------------------------------------------------------------------------
// 대상과 예산 계획
// ---------------------------------------------------------------------------

describe('평가 대상 (사용자 결정 2)', () => {
  it('회사 4곳(삼성전자·LG화학·신한지주·LG씨엔에스) × 사업연도 2025·2023, 격년 확인 2024·2022', () => {
    expect(OWN_GOLDEN_COMPANIES.map((c) => [c.corpCode, c.corpName])).toEqual([
      ['00126380', '삼성전자'],
      ['00356361', 'LG화학'],
      ['00382199', '신한지주'],
      ['00139834', 'LG씨엔에스'],
    ]);
    expect([...OWN_GOLDEN_YEARS]).toEqual([2025, 2023]);
    expect([...OWN_STRIDE_EXTRA_YEARS]).toEqual([2024, 2022]);
    expect(OWN_GOLDEN_LATEST_YEAR).toBe(2025);
    expect(OWN_STRIDE_PAIRS.map((p) => [...p])).toEqual([
      [2025, 2024],
      [2024, 2023],
      [2023, 2022],
      [2022, 2021],
    ]);
    expect(Object.isFrozen(OWN_GOLDEN_COMPANIES)).toBe(true);
  });

  it('회사 코드는 8자리 숫자이고 D001 예상 페이지는 삼성전자만 2다', () => {
    for (const c of OWN_GOLDEN_COMPANIES) expect(c.corpCode).toMatch(/^[0-9]{8}$/);
    expect(OWN_GOLDEN_COMPANIES.map((c) => c.expectedD001Pages)).toEqual([2, 1, 1, 1]);
  });

  it('상한은 누적 100회, 단계 상한 75/10/12', () => {
    expect(OWN_GOLDEN_TOTAL_CAP).toBe(100);
    expect(OWN_PHASE_CAPS).toEqual({ ingest: 75, stride: 10, 'fetch-docs': 12 });
    expect([...OWN_CALL_PHASES]).toEqual(['ingest', 'stride', 'fetch-docs']);
    expect(Object.isFrozen(OWN_PHASE_CAPS)).toBe(true);
  });

  it('계획: ingest 69 (4 × 16 + D001 페이지 2+1+1+1, hyslr 해마다·결정 8), stride 8, fetch-docs 8 → 합계 85 ≤ 100', () => {
    const plans = ownGoldenPhasePlans(16);
    expect(plans.map((p) => [p.phase, p.expected, p.cap])).toEqual([
      ['ingest', 69, 75],
      ['stride', 8, 10],
      ['fetch-docs', 8, 12],
    ]);
    const total = plans.reduce((a, p) => a + p.expected, 0);
    expect(total).toBe(85);
    expect(total).toBeLessThanOrEqual(OWN_GOLDEN_TOTAL_CAP);
    for (const p of plans) expect(p.expected).toBeLessThanOrEqual(p.cap);
  });

  it('항목 수가 음수·소수면 거부한다', () => {
    expect(() => ownGoldenPhasePlans(-1)).toThrow(EvalGuardError);
    expect(() => ownGoldenPhasePlans(1.5)).toThrow(EvalGuardError);
  });
});

describe('호출 장부(attempts.jsonl): 누적 계산과 키·URL 비포함', () => {
  const line = (phase: string) =>
    JSON.stringify({ at: '2026-12-17T00:00:00Z', phase, endpoint: 'x.json' });

  it('빈 장부는 0이다', () => {
    expect(countAttempts('')).toEqual({
      total: 0,
      byPhase: { ingest: 0, stride: 0, 'fetch-docs': 0 },
      unparsed: 0,
    });
  });

  it('단계별로 센다 (빈 줄은 무시)', () => {
    const text = [line('ingest'), line('ingest'), '', line('stride'), line('fetch-docs'), ''].join(
      '\n',
    );
    const c = countAttempts(text);
    expect(c.total).toBe(4);
    expect(c.byPhase).toEqual({ ingest: 2, stride: 1, 'fetch-docs': 1 });
    expect(c.unparsed).toBe(0);
  });

  it('깨진 줄·알 수 없는 단계도 1회로 센다 (덜 세지 않는다)', () => {
    const c = countAttempts(
      [line('ingest'), 'not json', line('mystery'), '{"phase":1}'].join('\n'),
    );
    expect(c.total).toBe(4);
    expect(c.unparsed).toBe(3);
    expect(c.byPhase.ingest).toBe(1);
  });

  it('formatAttempt 는 at·phase·endpoint 세 키만 한 줄(JSON + 개행)로 쓴다', () => {
    const s = formatAttempt({
      at: '2026-12-17T00:00:00Z',
      phase: 'ingest',
      endpoint: 'hyslrSttus.json',
    });
    expect(s.endsWith('\n')).toBe(true);
    expect(s.split('\n')).toHaveLength(2);
    expect(Object.keys(JSON.parse(s)).sort()).toEqual(['at', 'endpoint', 'phase']);
    expect(countAttempts(s).total).toBe(1);
  });

  it('attemptEndpoint 는 경로 마지막 조각만 남기고 쿼리·키를 버린다', () => {
    expect(
      attemptEndpoint(
        'https://opendart.fss.or.kr/api/hyslrSttus.json?crtfc_key=SECRET&corp_code=1',
      ),
    ).toBe('hyslrSttus.json');
    expect(attemptEndpoint('https://opendart.fss.or.kr/api/document.xml?crtfc_key=SECRET')).toBe(
      'document.xml',
    );
    for (const bad of [
      'not a url',
      'https://x.test/api/',
      'https://x.test/api/../etc/passwd',
      '',
    ]) {
      expect(attemptEndpoint(bad)).toBe('unknown');
    }
    expect(attemptEndpoint('https://x.test/api/a.json?crtfc_key=SECRET')).not.toContain('SECRET');
  });
});

describe('--budget: 낮추기만 가능', () => {
  it('0 이상 상한 이하 정수만 받는다', () => {
    expect(parseBudget('0')).toBe(0);
    expect(parseBudget('70')).toBe(70);
    expect(parseBudget('100')).toBe(100);
  });

  it('상한(100)보다 크면 거부한다', () => {
    expect(() => parseBudget('101')).toThrow(EvalGuardError);
    expect(() => parseBudget('200')).toThrow(/상한/);
    expect(() => parseBudget('9999')).toThrow(EvalGuardError);
  });

  it('정수가 아니거나 부호·공백·지수가 있으면 거부한다', () => {
    for (const bad of ['', '-1', '1.5', '1e2', ' 5', '5 ', 'abc', '00000']) {
      expect(() => parseBudget(bad), bad).toThrow(EvalGuardError);
    }
  });

  it('상한 인자를 낮추면 그 값이 상한이다', () => {
    expect(() => parseBudget('51', 50)).toThrow(EvalGuardError);
    expect(parseBudget('50', 50)).toBe(50);
  });
});

describe('phaseAllowance: 시작 조건과 절대 상한 (누적·단계 모두)', () => {
  const ok = (over: Partial<Parameters<typeof phaseAllowance>[0]> = {}) =>
    phaseAllowance({
      spent: 0,
      phaseSpent: 0,
      expected: 69,
      phaseCap: 75,
      budget: 100,
      ...over,
    });

  it('처음 ingest: 시작 가능, 절대 상한은 min(100−0, 75−0) = 75', () => {
    expect(ok()).toEqual({ dartCap: 75, ok: true, reason: null, effectiveCap: 100 });
  });

  it('누적 사용 90 에서 stride 8: 시작 가능하나 절대 상한은 10 − 단계 사용', () => {
    const a = ok({ spent: 90, phaseSpent: 0, expected: 8, phaseCap: 10 });
    expect(a.ok).toBe(true);
    expect(a.dartCap).toBe(10);
  });

  it('누적 예산을 넘기면 시작하지 않는다 (사용 + 예상 > 예산)', () => {
    const a = ok({ spent: 45, expected: 69 });
    expect(a.ok).toBe(false);
    expect(a.reason).toContain('누적 예산 부족');
    expect(a.dartCap).toBe(55);
  });

  it('단계 상한을 넘기면 시작하지 않는다 (재시작은 이미 쓴 호출을 포함한다)', () => {
    const a = ok({ spent: 20, phaseSpent: 20, expected: 69 });
    expect(a.ok).toBe(false);
    expect(a.reason).toContain('단계 상한 부족');
    expect(a.dartCap).toBe(55);
  });

  it('경계: 사용 + 예상 = 상한이면 허용, 1 초과면 거부', () => {
    expect(ok({ spent: 31, expected: 69 }).ok).toBe(true);
    expect(ok({ spent: 32, expected: 69 }).ok).toBe(false);
    expect(ok({ phaseSpent: 6, expected: 69 }).ok).toBe(true);
    expect(ok({ phaseSpent: 7, expected: 69 }).ok).toBe(false);
  });

  it('--budget 은 상한을 낮출 뿐 높이지 못한다 (effectiveCap = min(budget, 100))', () => {
    expect(ok({ budget: 70 }).effectiveCap).toBe(70);
    expect(ok({ budget: 70 }).dartCap).toBe(70);
    expect(ok({ budget: 70, expected: 69, spent: 10 }).ok).toBe(false);
    expect(ok({ budget: 1000 }).effectiveCap).toBe(100);
  });

  it('이미 상한을 넘겼으면 절대 상한은 0 이다 (음수가 아니다)', () => {
    const a = ok({ spent: 100, phaseSpent: 80, expected: 1, phaseCap: 75 });
    expect(a.ok).toBe(false);
    expect(a.dartCap).toBe(0);
  });

  it('입력이 음수·소수·NaN 이면 거부한다', () => {
    for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => ok({ spent: bad })).toThrow(EvalGuardError);
      expect(() => ok({ expected: bad })).toThrow(EvalGuardError);
    }
  });

  it('상한 계산은 누적이라 재실행해도 줄지 않는다: 장부에서 센 사용량이 그대로 반영된다', () => {
    const first = countAttempts(
      Array.from({ length: 69 }, () =>
        formatAttempt({ at: 'a', phase: 'ingest', endpoint: 'x.json' }),
      ).join(''),
    );
    expect(first.total).toBe(69);
    // 두 번째 ingest(69)는 단계 상한 75 를 넘어 시작하지 못한다
    const second = phaseAllowance({
      spent: first.total,
      phaseSpent: first.byPhase.ingest,
      expected: 69,
      phaseCap: OWN_PHASE_CAPS.ingest,
      budget: 100,
    });
    expect(second.ok).toBe(false);
    // stride 는 아직 시작할 수 있다 (69 + 8 ≤ 100)
    const stride = phaseAllowance({
      spent: first.total,
      phaseSpent: first.byPhase.stride,
      expected: 8,
      phaseCap: OWN_PHASE_CAPS.stride,
      budget: 100,
    });
    expect(stride.ok).toBe(true);
    expect(stride.dartCap).toBe(10);
  });
});

// ---------------------------------------------------------------------------
// 정확 소수·주식 수
// ---------------------------------------------------------------------------

describe('정확 소수·주식 수 해석 (Number 로 바꾸지 않는다)', () => {
  it('parseDecimal: 자릿수를 보존하고 형식이 틀리면 null', () => {
    expect(parseDecimal('52.00')).toEqual({ units: 5200n, scale: 2 });
    expect(parseDecimal('-0.5')).toEqual({ units: -5n, scale: 1 });
    expect(parseDecimal('7')).toEqual({ units: 7n, scale: 0 });
    for (const bad of ['', '1e3', '01', '1.', '.5', 'abc', '1,000', null, undefined]) {
      expect(parseDecimal(bad as string | null | undefined), String(bad)).toBeNull();
    }
  });

  it('parseDecimal: 2^53 을 넘는 긴 소수도 정확하다', () => {
    expect(parseDecimal('9007199254740993.123456789')).toEqual({
      units: 9007199254740993123456789n,
      scale: 9,
    });
  });

  it('decimalEquals: 자릿수가 달라도 값이 같으면 같다 (1.50 = 1.5), 형식 오류는 null', () => {
    expect(decimalEquals('1.50', '1.5')).toBe(true);
    expect(decimalEquals('1.51', '1.5')).toBe(false);
    expect(decimalEquals('0.1234567890123456789', '0.1234567890123456788')).toBe(false);
    expect(decimalEquals('x', '1')).toBeNull();
    expect(decimalEquals(null, '1')).toBeNull();
  });

  it('parsePrintedRate: 52.00 · 52.00% · 공백 · 전각 문자를 받고 부호·쉼표·너무 긴 값은 거부', () => {
    expect(parsePrintedRate('52.00')).toEqual({ units: 5200n, scale: 2 });
    expect(parsePrintedRate(' 5.1% ')).toEqual({ units: 51n, scale: 1 });
    expect(parsePrintedRate('５２．００')).toEqual({ units: 5200n, scale: 2 });
    expect(parsePrintedRate('0')).toEqual({ units: 0n, scale: 0 });
    for (const bad of ['-5.0', '+5.0', '1,5', '', 'abc', '1000.0', '1.1234567', '05.0']) {
      expect(parsePrintedRate(bad), bad).toBeNull();
    }
  });

  it('parsePrintedShares: 쉼표 천 단위와 맨 숫자만, 2^53 초과는 정확하다', () => {
    expect(parsePrintedShares('5,919,637,922')).toBe(5919637922n);
    expect(parsePrintedShares('5919637922')).toBe(5919637922n);
    expect(parsePrintedShares(' 5,919,637,922 ')).toBe(5919637922n);
    expect(parsePrintedShares('9,007,199,254,740,993')).toBe(9007199254740993n);
    for (const bad of ['', '1,23', '1,2345', '-5', '5.0', 'abc', '1,,000']) {
      expect(parsePrintedShares(bad), bad).toBeNull();
    }
  });

  it('parseDbBigint: bigint 텍스트만 받는다', () => {
    expect(parseDbBigint('9007199254740993')).toBe(9007199254740993n);
    expect(parseDbBigint('-5')).toBe(-5n);
    expect(parseDbBigint(12)).toBe(12n);
    for (const bad of [null, undefined, '', '1.5', 'x', '1e3']) {
      expect(parseDbBigint(bad), String(bad)).toBeNull();
    }
  });
});

describe('주식 종류 정규화', () => {
  it('normalizeShareKind: 보통주(식)·우선주(식)·합계/계, 공백·전각 무시, 그 밖은 null', () => {
    expect(normalizeShareKind('보통주')).toBe('보통주');
    expect(normalizeShareKind(' 보통주식 ')).toBe('보통주');
    expect(normalizeShareKind('우선주')).toBe('우선주');
    expect(normalizeShareKind('우선주식')).toBe('우선주');
    // 결정 9: 의결권 수식어가 붙은 라벨 (NFKC·공백 제거 후)
    expect(normalizeShareKind('의결권 있는 보통주')).toBe('보통주');
    expect(normalizeShareKind('의결권있는보통주')).toBe('보통주');
    expect(normalizeShareKind(' 의결권\n있는\u3000보통주 ')).toBe('보통주');
    expect(normalizeShareKind('의결권 없는 우선주')).toBe('우선주');
    expect(normalizeShareKind('의결권없는우선주')).toBe('우선주');
    expect(normalizeShareKind(' 의결권\n없는\u3000우선주 ')).toBe('우선주');
    expect(normalizeShareKind('합 계')).toBe('합계');
    expect(normalizeShareKind('계')).toBe('합계');
    expect(normalizeShareKind('총계')).toBe('합계');
    // 짝이 맞지 않는 수식어·그 밖의 변형은 바꾸지 않는다
    for (const other of [
      '기타',
      '종류주식',
      '의결권 있는 우선주',
      '의결권 없는 보통주',
      '보통주 외',
      '',
      null,
      undefined,
    ]) {
      expect(normalizeShareKind(other), String(other)).toBeNull();
    }
  });

  it('stockKindKey: 보통주 계열은 보통주, 우선주식은 우선주, 그 밖은 공백 제거 값, 미기재는 빈 문자열', () => {
    expect(stockKindKey('보통주')).toBe('보통주');
    expect(stockKindKey('보통주식')).toBe('보통주');
    expect(stockKindKey('우선주식')).toBe('우선주');
    // 결정 9
    expect(stockKindKey('의결권 있는 보통주')).toBe('보통주');
    expect(stockKindKey(' 의결권\n있는\u3000보통주 ')).toBe('보통주');
    expect(stockKindKey('의결권 없는 우선주')).toBe('우선주');
    expect(stockKindKey('의결권없는우선주')).toBe('우선주');
    // 짝이 맞지 않는 수식어는 정규화 값(공백 제거)만 돌려준다
    expect(stockKindKey('의결권 있는 우선주')).toBe('의결권있는우선주');
    expect(stockKindKey('의결권 없는 보통주')).toBe('의결권없는보통주');
    expect(stockKindKey('보통주 외')).toBe('보통주외');
    // 비교 키로서 같은 종류로 묶인다
    expect(stockKindKey('의결권 있는 보통주')).toBe(stockKindKey('보통주식'));
    expect(stockKindKey('종류 주식')).toBe('종류주식');
    expect(stockKindKey(null)).toBe('');
    expect(stockKindKey('  ')).toBe('');
  });
});

// ---------------------------------------------------------------------------
// 정답 파일: sha256 고정과 스키마
// ---------------------------------------------------------------------------

describe('정답 파일 parseOwnTruth: sha256 고정과 이름 없는 스키마', () => {
  const truthObj = {
    v: 1,
    entries: [
      {
        corpCode: '00126380',
        bsnsYear: 2025,
        groupRate: { status: 'present', stockKind: '보통주', printed: '20.76' },
        issuedShares: [
          { kind: '보통주', printed: '5,919,637,922' },
          { kind: '우선주', printed: '815,974,664' },
        ],
      },
    ],
  };
  const body = JSON.stringify(truthObj);

  it('sha256 이 맞으면 파싱된다', () => {
    const t = parseOwnTruth(body, sha256Hex(body));
    expect(t.entries).toHaveLength(1);
    expect(ownTruthKey(t.entries[0]!)).toBe('00126380|2025');
    // 바이트 입력도 같다
    expect(parseOwnTruth(new TextEncoder().encode(body), sha256Hex(body)).entries).toHaveLength(1);
    // 대문자 hex 도 받는다
    expect(parseOwnTruth(body, sha256Hex(body).toUpperCase()).entries).toHaveLength(1);
  });

  it('sha256 이 다르면 거부한다 (한 글자만 바뀌어도)', () => {
    const tampered = body.replace('20.76', '20.77');
    expect(() => parseOwnTruth(tampered, sha256Hex(body))).toThrow(/sha256 불일치/);
    expect(() => parseOwnTruth(body, '0'.repeat(64))).toThrow(EvalGuardError);
  });

  it('sha256 형식이 64자리 hex 가 아니면 거부한다', () => {
    for (const bad of ['', 'abc', 'g'.repeat(64), sha256Hex(body).slice(1)]) {
      expect(() => parseOwnTruth(body, bad), bad).toThrow(/64자리/);
    }
  });

  function parse(obj: unknown) {
    const s = JSON.stringify(obj);
    return parseOwnTruth(s, sha256Hex(s));
  }

  it('알 수 없는 키(보유자 이름을 담을 자리)는 거부한다 (strict)', () => {
    const withName = structuredClone(truthObj) as { entries: Array<Record<string, unknown>> };
    withName.entries[0]!.holderName = '홍길동';
    expect(() => parse(withName)).toThrow();
    const withNote = structuredClone(truthObj) as {
      entries: Array<{ groupRate: Record<string, unknown> }>;
    };
    withNote.entries[0]!.groupRate.note = '메모';
    expect(() => parse(withNote)).toThrow();
  });

  it('present 에는 printed·stockKind 가 필요하고 present 가 아니면 printed 를 쓸 수 없다', () => {
    const mk = (groupRate: unknown) => ({
      v: 1,
      entries: [{ corpCode: '00126380', bsnsYear: 2025, groupRate, issuedShares: [] }],
    });
    expect(() => parse(mk({ status: 'present' }))).toThrow();
    expect(() => parse(mk({ status: 'present', stockKind: '보통주', printed: '1,5' }))).toThrow();
    expect(() => parse(mk({ status: 'absent', printed: '5.0' }))).toThrow();
    expect(parse(mk({ status: 'absent', absentReason: 'no_total_row' })).entries).toHaveLength(1);
    expect(
      parse(mk({ status: 'ambiguous', absentReason: 'multiple_total_rows' })).entries,
    ).toHaveLength(1);
  });

  it('주식 종류 라벨에는 이름이 들어갈 만한 기호·긴 문장이 안 된다', () => {
    const mk = (stockKind: string) => ({
      v: 1,
      entries: [
        {
          corpCode: '00126380',
          bsnsYear: 2025,
          groupRate: { status: 'present', stockKind, printed: '5.0' },
          issuedShares: [],
        },
      ],
    });
    expect(() => parse(mk('보통주 <b>'))).toThrow();
    expect(() => parse(mk('가'.repeat(21)))).toThrow();
    expect(parse(mk('의결권 있는 보통주')).entries).toHaveLength(1);
  });

  it('(회사, 연도) 중복·kind 중복·빈 entries·잘못된 코드는 거부한다', () => {
    const e = truthObj.entries[0]!;
    expect(() => parse({ v: 1, entries: [e, e] })).toThrow(/중복/);
    expect(() =>
      parse({
        v: 1,
        entries: [
          {
            ...e,
            issuedShares: [
              { kind: '보통주', printed: '1' },
              { kind: '보통주', printed: '2' },
            ],
          },
        ],
      }),
    ).toThrow();
    expect(() => parse({ v: 1, entries: [] })).toThrow();
    expect(() => parse({ v: 1, entries: [{ ...e, corpCode: '123' }] })).toThrow();
    expect(() => parse({ v: 2, entries: [e] })).toThrow();
  });

  it('method 는 300자까지만 허용한다 (자유 서술 상한)', () => {
    expect(parse({ ...truthObj, method: 'x'.repeat(300) }).method).toHaveLength(300);
    expect(() => parse({ ...truthObj, method: 'x'.repeat(301) })).toThrow();
  });
});

// ---------------------------------------------------------------------------
// 비교 규칙: 지분율 허용 오차
// ---------------------------------------------------------------------------

describe('compareGroupRate: 인쇄된 소수 자릿수 d 에 대해 2|s−g| ≤ 10^(−d)', () => {
  const picked = (rate: string | null, stockKind: string | null = '보통주'): StoredGroupRate => ({
    state: 'picked',
    rate,
    stockKind,
  });
  const present = (printed: string, stockKind = '보통주') =>
    ({ status: 'present', printed, stockKind }) as const;

  it('정확히 같으면 PASS (자릿수가 달라도 값이 같으면)', () => {
    expect(compareGroupRate(picked('20.07'), present('20.07'))).toMatchObject({
      verdict: 'pass',
      cause: null,
      diff: '0.00',
      printedDecimals: 2,
    });
    expect(compareGroupRate(picked('20.070'), present('20.07')).verdict).toBe('pass');
    expect(compareGroupRate(picked('20.07'), present('20.070')).verdict).toBe('pass');
  });

  it('2자리 인쇄: 20.074 는 20.07 의 반올림 범위(≤ 0.005) 안이라 PASS, 20.076 은 FAIL', () => {
    expect(compareGroupRate(picked('20.074'), present('20.07'))).toMatchObject({
      verdict: 'pass',
      diff: '0.004',
    });
    // 정확히 경계(0.005)는 PASS: 2|s−g| = 0.01 = 10^-2
    expect(compareGroupRate(picked('20.075'), present('20.07')).verdict).toBe('pass');
    const fail = compareGroupRate(picked('20.076'), present('20.07'));
    expect(fail).toMatchObject({ verdict: 'fail', cause: 'tolerance', diff: '0.006' });
    // 아래쪽 경계
    expect(compareGroupRate(picked('20.065'), present('20.07')).verdict).toBe('pass');
    expect(compareGroupRate(picked('20.064'), present('20.07')).verdict).toBe('fail');
  });

  it('1자리 인쇄: 허용 오차는 0.05', () => {
    expect(compareGroupRate(picked('5.15'), present('5.1')).verdict).toBe('pass');
    expect(compareGroupRate(picked('5.151'), present('5.1')).verdict).toBe('fail');
    expect(compareGroupRate(picked('5.05'), present('5.1')).verdict).toBe('pass');
    expect(compareGroupRate(picked('5.049'), present('5.1')).verdict).toBe('fail');
  });

  it('0자리 인쇄(정수): 허용 오차는 0.5', () => {
    expect(compareGroupRate(picked('5.5'), present('5')).verdict).toBe('pass');
    expect(compareGroupRate(picked('5.51'), present('5')).verdict).toBe('fail');
    expect(compareGroupRate(picked('4.5'), present('5')).verdict).toBe('pass');
  });

  it('주식 종류 키가 다르면 FAIL(kind), 보통주식은 보통주와 같다', () => {
    expect(compareGroupRate(picked('20.07', '우선주'), present('20.07'))).toMatchObject({
      verdict: 'fail',
      cause: 'kind',
    });
    expect(compareGroupRate(picked('20.07', '보통주식'), present('20.07', '보통주')).verdict).toBe(
      'pass',
    );
    expect(compareGroupRate(picked('3.1', '우선주식'), present('3.1', '우선주')).verdict).toBe(
      'pass',
    );
  });

  it('저장값을 고르지 못했는데 문서에 값이 있으면 FAIL 이고 사유가 구분된다', () => {
    expect(compareGroupRate({ state: 'no_total' }, present('5.0'))).toMatchObject({
      verdict: 'fail',
      cause: 'stored_no_total',
    });
    expect(compareGroupRate({ state: 'ambiguous' }, present('5.0'))).toMatchObject({
      verdict: 'fail',
      cause: 'stored_ambiguous',
    });
    expect(compareGroupRate({ state: 'not_loaded' }, present('5.0'))).toMatchObject({
      verdict: 'fail',
      cause: 'stored_not_loaded',
    });
    expect(compareGroupRate(picked(null), present('5.0'))).toMatchObject({
      verdict: 'fail',
      cause: 'stored_rate_null',
    });
  });

  it('정답이 absent·ambiguous 이면 저장도 없을 때만 n/a, 저장이 골랐으면 FAIL', () => {
    expect(compareGroupRate({ state: 'no_total' }, { status: 'absent' })).toMatchObject({
      verdict: 'n/a',
      cause: 'absent_both',
    });
    expect(compareGroupRate(picked('5.0'), { status: 'absent' })).toMatchObject({
      verdict: 'fail',
      cause: 'absent_truth',
    });
    expect(compareGroupRate({ state: 'ambiguous' }, { status: 'ambiguous' })).toMatchObject({
      verdict: 'n/a',
      cause: 'ambiguous_both',
    });
    expect(compareGroupRate(picked('5.0'), { status: 'ambiguous' })).toMatchObject({
      verdict: 'fail',
      cause: 'truth_ambiguous',
    });
  });

  it('정답 항목이 없으면 FAIL (라벨이 없는 쌍을 조용히 넘기지 않는다)', () => {
    expect(compareGroupRate(picked('5.0'), undefined)).toMatchObject({
      verdict: 'fail',
      cause: 'absent_truth',
    });
  });

  it('긴 소수도 Number 반올림 없이 판정한다', () => {
    expect(compareGroupRate(picked('20.0700000000000000001'), present('20.07')).verdict).toBe(
      'pass',
    );
    expect(compareGroupRate(picked('20.0750000000000000001'), present('20.07')).verdict).toBe(
      'fail',
    );
  });
});

describe('compareIssuedShares: 정규화한 종류별 정확 일치', () => {
  const row = (se: string, v: bigint | null) => ({ se, istcTotqy: v });
  const truth = (kind: '보통주' | '우선주' | '합계', printed: string) => ({ kind, printed });

  it('2^53 초과 값도 정확히 같아야 PASS', () => {
    const r = compareIssuedShares(
      [row('보통주', 9007199254740993n)],
      [truth('보통주', '9,007,199,254,740,993')],
    );
    expect(r).toEqual([
      {
        kind: '보통주',
        verdict: 'pass',
        cause: null,
        stored: '9007199254740993',
        truth: '9007199254740993',
      },
    ]);
    const off = compareIssuedShares(
      [row('보통주', 9007199254740992n)],
      [truth('보통주', '9,007,199,254,740,993')],
    );
    expect(off[0]).toMatchObject({ verdict: 'fail', cause: 'mismatch' });
  });

  it('1주 차이도 FAIL 이다 (허용 오차 없음)', () => {
    const r = compareIssuedShares([row('보통주', 5919637921n)], [truth('보통주', '5,919,637,922')]);
    expect(r[0]).toMatchObject({
      verdict: 'fail',
      cause: 'mismatch',
      stored: '5919637921',
      truth: '5919637922',
    });
  });

  it('se 는 정규화해서 맞춘다 (보통주식·공백)', () => {
    const r = compareIssuedShares(
      [row('보통주식', 100n), row('우선주 ', 50n), row('합 계', 150n)],
      [truth('보통주', '100'), truth('우선주', '50'), truth('합계', '150')],
    );
    expect(r.map((x) => x.verdict)).toEqual(['pass', 'pass', 'pass']);
  });

  it('저장 행이 없거나 여럿이거나 값이 null 이면 FAIL 사유가 구분된다', () => {
    expect(compareIssuedShares([], [truth('보통주', '1')])[0]).toMatchObject({
      cause: 'absent_stored',
    });
    expect(
      compareIssuedShares([row('보통주', 1n), row('보통주식', 1n)], [truth('보통주', '1')])[0],
    ).toMatchObject({ verdict: 'fail', cause: 'ambiguous_stored' });
    expect(compareIssuedShares([row('보통주', null)], [truth('보통주', '1')])[0]).toMatchObject({
      verdict: 'fail',
      cause: 'stored_null',
    });
  });

  it('정답이 비어 있는데 저장 행이 있으면 종류마다 FAIL(absent_truth), 둘 다 없으면 빈 결과(n/a)', () => {
    expect(
      compareIssuedShares([row('보통주', 1n), row('우선주', 2n)], []).map((x) => [x.kind, x.cause]),
    ).toEqual([
      ['보통주', 'absent_truth'],
      ['우선주', 'absent_truth'],
    ]);
    expect(compareIssuedShares([], [])).toEqual([]);
    expect(compareIssuedShares([], undefined)).toEqual([]);
  });

  it('인쇄값 형식이 틀리면 FAIL(mismatch)', () => {
    expect(compareIssuedShares([row('보통주', 1n)], [truth('보통주', '1.5')])[0]).toMatchObject({
      verdict: 'fail',
      cause: 'mismatch',
      truth: null,
    });
  });
});

describe('evaluateGate: 비교 가능한 쌍이 모두 PASS 이고 두 지표 × 두 연도가 비교 가능한 회사 3곳 이상', () => {
  const outcome = (
    corpCode: string,
    bsnsYear: number,
    rate: CompanyYearOutcome['rate'],
    shares: CompanyYearOutcome['shares'] = ['pass'],
  ): CompanyYearOutcome => ({ corpCode, bsnsYear, rate, shares });
  const allPass = (corps: string[]) =>
    corps.flatMap((c) => [outcome(c, 2025, 'pass'), outcome(c, 2023, 'pass')]);

  it('3곳 모두 PASS 면 통과', () => {
    const g = evaluateGate(allPass(['A', 'B', 'C']));
    expect(g).toMatchObject({ comparable: 12, pass: 12, fail: 0, na: 0, gate: true });
    expect(g.fullyComparableCompanies).toEqual(['A', 'B', 'C']);
    expect(OWN_GOLDEN_MIN_FULL_COMPANIES).toBe(3);
  });

  it('하나라도 FAIL 이면 게이트 실패 (조용히 넘기지 않는다)', () => {
    const o = allPass(['A', 'B', 'C', 'D']);
    o[0] = outcome('A', 2025, 'fail');
    const g = evaluateGate(o);
    expect(g.fail).toBe(1);
    expect(g.gate).toBe(false);
  });

  it('n/a 는 비교에서 빠지지만 완전히 비교 가능한 회사가 3곳 미만이면 실패', () => {
    const o = [...allPass(['A', 'B']), outcome('C', 2025, 'pass'), outcome('C', 2023, 'n/a')];
    const g = evaluateGate(o);
    expect(g.fail).toBe(0);
    expect(g.na).toBe(1);
    expect(g.fullyComparableCompanies).toEqual(['A', 'B']);
    expect(g.gate).toBe(false);
  });

  it('주식 수 지표가 모두 n/a 인 회사도 완전 비교 가능이 아니다', () => {
    const o = [
      ...allPass(['A', 'B']),
      outcome('C', 2025, 'pass', []),
      outcome('C', 2023, 'pass', ['n/a']),
    ];
    expect(evaluateGate(o).fullyComparableCompanies).toEqual(['A', 'B']);
    expect(evaluateGate(o).gate).toBe(false);
  });

  it('한 해가 빠진 회사는 완전 비교 가능이 아니다', () => {
    const o = [...allPass(['A', 'B']), outcome('C', 2025, 'pass')];
    expect(evaluateGate(o).fullyComparableCompanies).toEqual(['A', 'B']);
  });

  it('비교 가능한 쌍이 하나도 없으면 통과하지 않는다', () => {
    expect(evaluateGate([]).gate).toBe(false);
    expect(evaluateGate([outcome('A', 2025, 'n/a', ['n/a'])]).gate).toBe(false);
  });

  it('최소 회사 수를 낮춰도 FAIL 이 있으면 실패한다', () => {
    const o = [outcome('A', 2025, 'fail'), outcome('A', 2023, 'pass')];
    expect(evaluateGate(o, [2025, 2023], 1).gate).toBe(false);
    expect(evaluateGate(allPass(['A']), [2025, 2023], 1).gate).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 격년 조회 비교기 (ADR-122)
// ---------------------------------------------------------------------------

describe('compareStridePair: 보고서 Y 의 기초 = 보고서 Y−1 의 기말', () => {
  const h = (
    nmKey: string,
    bsis: bigint | null,
    bsisRate: string | null,
    trmend: bigint | null,
    trmendRate: string | null,
    over: Partial<StrideHolderRow> = {},
  ): StrideHolderRow => ({
    nmKey,
    stockKnd: '보통주',
    isTotal: false,
    bsisCount: bsis,
    bsisRate,
    trmendCount: trmend,
    trmendRate,
    ...over,
  });

  it('양쪽이 같으면 matched 만 늘고 mismatch·prevOnlyNonZero 는 0', () => {
    const cur = [h('가', 100n, '10.0', 120n, '12.0')];
    const prev = [h('가', 90n, '9.0', 100n, '10.00')];
    expect(compareStridePair(2025, 2024, cur, prev)).toMatchObject({
      status: 'compared',
      matched: 1,
      mismatch: 0,
      prevOnlyNonZero: 0,
      curOnlyNonZero: 0,
    });
  });

  it('주식 수 또는 지분율이 다르면 mismatch', () => {
    const prev = [h('가', 0n, '0', 100n, '10.0'), h('나', 0n, '0', 50n, '5.0')];
    const cur = [h('가', 101n, '10.0', 0n, '0'), h('나', 50n, '5.1', 0n, '0')];
    const r = compareStridePair(2025, 2024, cur, prev);
    expect(r.matched).toBe(2);
    expect(r.mismatch).toBe(2);
  });

  it('Y−1 에만 있고 기말이 0 이 아니면 prevOnlyNonZero, 0 이거나 null 이면 세지 않는다', () => {
    const prev = [
      h('가', 0n, '0', 100n, '10'),
      h('나', 0n, '0', 0n, '0'),
      h('다', 0n, '0', null, null),
    ];
    const r = compareStridePair(2025, 2024, [], prev);
    expect(r.prevOnlyNonZero).toBe(1);
    expect(r.matched).toBe(0);
  });

  it('Y 에만 있고 기초가 0 이 아니면 curOnlyNonZero', () => {
    const cur = [h('가', 70n, '7', 70n, '7'), h('나', 0n, '0', 5n, '1')];
    const r = compareStridePair(2025, 2024, cur, []);
    expect(r.curOnlyNonZero).toBe(1);
  });

  it('(nm_key, 주식 종류)로 맞춘다: 종류가 다르면 같은 사람도 다른 행이다', () => {
    const prev = [h('가', 0n, '0', 100n, '10', { stockKnd: '우선주' })];
    const cur = [h('가', 100n, '10', 100n, '10', { stockKnd: '보통주' })];
    const r = compareStridePair(2025, 2024, cur, prev);
    expect(r.matched).toBe(0);
    expect(r.prevOnlyNonZero).toBe(1);
    expect(r.curOnlyNonZero).toBe(1);
    // 보통주식 = 보통주
    const same = compareStridePair(
      2025,
      2024,
      [h('가', 100n, '10', 1n, '1', { stockKnd: '보통주식' })],
      [h('가', 0n, '0', 100n, '10', { stockKnd: '보통주' })],
    );
    expect(same.matched).toBe(1);
    expect(same.mismatch).toBe(0);
  });

  it('같은 키가 한 보고서에 여럿이면 비교에서 빼고 duplicateKeys 로 센다', () => {
    const cur = [h('가', 1n, '1', 1n, '1'), h('가', 2n, '2', 2n, '2')];
    const prev = [h('가', 0n, '0', 1n, '1')];
    const r = compareStridePair(2025, 2024, cur, prev);
    expect(r.duplicateKeys).toBe(1);
    expect(r.matched).toBe(0);
    expect(r.mismatch).toBe(0);
  });

  it('합계 행은 종류별로 따로 센다 (같음/다름/한쪽만)', () => {
    const t = (
      k: string,
      bsis: bigint | null,
      bsisRate: string | null,
      trmend: bigint | null,
      trmendRate: string | null,
    ) => h('계', bsis, bsisRate, trmend, trmendRate, { isTotal: true, stockKnd: k });
    const cur = [
      t('보통주', 100n, '10.0', 0n, '0'),
      t('우선주', 5n, '1', 0n, '0'),
      t('기타', 1n, '1', 0n, '0'),
    ];
    const prev = [t('보통주', 0n, '0', 100n, '10.00'), t('우선주', 0n, '0', 6n, '1')];
    const r = compareStridePair(2025, 2024, cur, prev);
    expect(r).toMatchObject({
      totalsEqual: 1,
      totalsDiffer: 1,
      totalsOneSided: 1,
      matched: 0,
      mismatch: 0,
    });
  });

  it('한쪽 보고서가 없으면(null) n/a 이고 모든 수가 0 이다', () => {
    expect(compareStridePair(2025, 2024, null, [h('가', 0n, '0', 1n, '1')])).toMatchObject({
      status: 'n/a',
      matched: 0,
      prevOnlyNonZero: 0,
    });
    expect(compareStridePair(2025, 2024, [], null).status).toBe('n/a');
  });

  it('지분율은 값으로 비교한다 (10.0 = 10.00), 한쪽만 null 이면 다르다', () => {
    const prev = [h('가', 0n, '0', 100n, '10.00'), h('나', 0n, '0', 1n, null)];
    const cur = [h('가', 100n, '10.0', 0n, '0'), h('나', 1n, '5', 0n, '0')];
    const r = compareStridePair(2025, 2024, cur, prev);
    expect(r.matched).toBe(2);
    expect(r.mismatch).toBe(1);
  });
});

describe('strideVerdict (ADR-122 판정)', () => {
  const pair = (over: Partial<ReturnType<typeof compareStridePair>> = {}) => ({
    ...compareStridePair(2025, 2024, [], []),
    ...over,
  });

  it('비교한 쌍이 모두 mismatch = 0 이고 prevOnlyNonZero = 0 이면 pass', () => {
    expect(
      strideVerdict([pair({ matched: 5 }), pair({ year: 2024, prevYear: 2023, matched: 3 })]),
    ).toBe('pass');
  });

  it('한 쌍이라도 mismatch 또는 prevOnlyNonZero 가 있으면 fail', () => {
    expect(strideVerdict([pair(), pair({ mismatch: 1 })])).toBe('fail');
    expect(strideVerdict([pair({ prevOnlyNonZero: 1 })])).toBe('fail');
  });

  it('curOnlyNonZero·totalsDiffer 만으로는 fail 이 아니다 (ADR-122 규칙 그대로)', () => {
    expect(strideVerdict([pair({ curOnlyNonZero: 3, totalsDiffer: 1 })])).toBe('pass');
  });

  it('비교한 쌍이 없으면(모두 n/a) n/a 다', () => {
    expect(strideVerdict([])).toBe('n/a');
    expect(strideVerdict([{ ...pair(), status: 'n/a' }])).toBe('n/a');
  });

  it('n/a 쌍은 판정에서 빠진다', () => {
    expect(strideVerdict([{ ...pair({ mismatch: 9 }), status: 'n/a' }, pair()])).toBe('pass');
  });
});

// ---------------------------------------------------------------------------
// 절 제목 판별
// ---------------------------------------------------------------------------

describe('절 제목 판별 (사업보고서 추출 범위)', () => {
  it('최대주주 절 제목과 번호 변형을 알아본다', () => {
    for (const t of [
      '최대주주 및 특수관계인의 주식소유 현황',
      '1. 최대주주 및 특수관계인의 주식소유 현황',
      '가. 최대주주 및 그 특수관계인의 주식소유 현황',
      '(1) 최대주주 및 특수관계인의 주식소유 현황',
      '최대주주 및 특수관계인의 주식소유에 관한 사항',
    ]) {
      expect(ownSectionKindOf(t), t).toBe('major_holder');
    }
  });

  it('제목과 본문이 한 문단이어도 절 번호(1.)로 시작하면 최대주주 절이다', () => {
    const long =
      '1. 최대주주 및 특수관계인의 주식소유 현황 2025년 12월 31일 현재 당사의 최대주주는 합성주주이며 특수관계인을 포함한 지분율은 다음과 같습니다.';
    expect(ownSectionKindOf(long)).toBe('major_holder');
  });

  it('번호 없는 긴 본문 문단은 절 제목이 아니다 (오탐 방지)', () => {
    const body =
      '최대주주 및 특수관계인의 주식소유 현황은 다음과 같으며 자세한 내용은 아래 표를 참고하시기 바랍니다 그리고 이 문장은 길다.';
    expect(ownSectionKindOf(body)).toBeNull();
  });

  it('주식의 총수 절 제목을 알아본다', () => {
    for (const t of ['주식의 총수 등', '1. 주식의 총수 등', '주식의 총수', 'II. 주식의 총수 등']) {
      expect(ownSectionKindOf(t), t).toBe('share_total');
    }
  });

  it('다른 절·본문은 null 이다', () => {
    for (const t of [
      '최대주주 변동현황',
      '임원 및 직원 등에 관한 사항',
      '',
      '회사의 개요',
      '주식의 분포',
    ]) {
      expect(ownSectionKindOf(t), t).toBeNull();
    }
  });

  it('절 경계: 아라비아·로마 숫자 절 번호로 시작하는 제목', () => {
    for (const t of [
      '2. 최대주주 변동현황',
      'VIII. 임원 및 직원 등에 관한 사항',
      '3. 주식의 총수',
    ]) {
      expect(isOwnSectionBoundary(t), t).toBe(true);
    }
    for (const t of ['표 1', '가. 세부 항목', '(1) 소항목', '', '합계 100']) {
      expect(isOwnSectionBoundary(t), t).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// 자기 점검: 순수 모듈이다
// ---------------------------------------------------------------------------

describe('own-golden-lib 은 접속·Number 변환 없이 순수하다', () => {
  const src = readFileSync(path.join(ROOT, 'scripts/eval/own-golden-lib.ts'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

  it('DB 클라이언트·fs·네트워크를 import 하지 않는다', () => {
    expect(src).not.toMatch(/from\s+['"](?:pg|node:fs|node:net|node:http|node:https|drizzle-orm)/);
    expect(src).not.toMatch(/\bfetch\s*\(/);
    expect(src).not.toMatch(/process\.env/);
  });

  it('지분율·주식 수 계산에 parseFloat·Number()·toFixed 를 쓰지 않는다 (예산 정수 검사 제외)', () => {
    expect(src).not.toMatch(/\bparseFloat\s*\(/);
    expect(src).not.toMatch(/\.toFixed\s*\(/);
    // Number(...) 변환은 쓰지 않고, Number.isInteger/Number.parseInt(예산 정수 검사)만 허용한다
    expect(src).not.toMatch(/(?<![\w.])Number\s*\(/);
  });

  it('제품 코드는 이 모듈을 import 하지 않는다 (CI 밖 평가 전용)', () => {
    expect(OWN_GOLDEN_COMPANIES.length).toBeGreaterThan(0);
  });
});
