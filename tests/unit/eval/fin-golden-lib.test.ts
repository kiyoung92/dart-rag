// P3-M4 (P3-24): 재무 골든 평가의 순수 함수 — 허용 오차, 표 단위·숫자 해석, sha256 고정, 개발 DB 읽기 전용 가드
// (다른 호스트·포트·DB 거부), SELECT 전용 가드, OpenDART 호출 상한, 추출 범위·단위 문장(isUnitStatement), 교차 확인
// 접속·네트워크 없음. 평가 실행 자체(eval:fin)는 CI 밖이다 (eval-not-in-ci.test.ts)
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  EvalGuardError,
  makeGuardedFetch,
  newFetchCounter,
  sha256Hex,
} from '../../../scripts/eval/eval-lib';
import {
  CROSSCHECK_ACCOUNTS,
  FIN_GOLDEN_ACCOUNTS,
  FIN_GOLDEN_COMPANIES,
  FIN_GOLDEN_EXPECTED_CALLS,
  FIN_GOLDEN_MAX_CALLS,
  FIN_GOLDEN_YEARS,
  assertCallBudget,
  assertSelectOnly,
  compareWithTolerance,
  finGoldenReadUrl,
  isSectionBoundaryHeading,
  isStatementSectionHeading,
  isUnitLine,
  isUnitStatement,
  parseDbInteger,
  parsePrintedNumber,
  parseRawAmount,
  parseTableUnit,
  parseTruth,
  pickRawAmounts,
  storedValueFor,
  truthKey,
  type TableUnit,
} from '../../../scripts/eval/fin-golden-lib';

const ROOT = path.resolve(import.meta.dirname, '../../..');

// ---------------------------------------------------------------------------
// 대상
// ---------------------------------------------------------------------------

describe('평가 대상 (사용자 결정 9)', () => {
  it('회사 4곳 × 연도 2개(2024·2025) × 계정 6개 = 48 쌍', () => {
    expect(FIN_GOLDEN_COMPANIES).toHaveLength(4);
    expect(FIN_GOLDEN_COMPANIES.map((c) => c.corpName)).toEqual([
      '삼성전자',
      '현대해상',
      '써니전자',
      '코오롱티슈진',
    ]);
    expect([...FIN_GOLDEN_YEARS]).toEqual([2024, 2025]);
    expect(FIN_GOLDEN_ACCOUNTS).toHaveLength(6);
    expect(FIN_GOLDEN_COMPANIES.length * FIN_GOLDEN_YEARS.length * FIN_GOLDEN_ACCOUNTS.length).toBe(
      48,
    );
  });

  it('기준: 삼성전자·현대해상은 연결, 써니전자·코오롱티슈진은 별도', () => {
    expect(FIN_GOLDEN_COMPANIES.map((c) => c.fsDiv)).toEqual(['CFS', 'CFS', 'OFS', 'OFS']);
  });

  it('호출 상한은 10회, 예상 8회 (회사 4 × 연도 2)', () => {
    expect(FIN_GOLDEN_MAX_CALLS).toBe(10);
    expect(FIN_GOLDEN_EXPECTED_CALLS).toBe(8);
    expect(FIN_GOLDEN_EXPECTED_CALLS).toBe(FIN_GOLDEN_COMPANIES.length * FIN_GOLDEN_YEARS.length);
    expect(FIN_GOLDEN_EXPECTED_CALLS).toBeLessThanOrEqual(FIN_GOLDEN_MAX_CALLS);
  });

  it('회사 코드는 8자리 숫자이고 목록이 동결돼 있다', () => {
    for (const c of FIN_GOLDEN_COMPANIES) expect(c.corpCode).toMatch(/^[0-9]{8}$/);
    expect(Object.isFrozen(FIN_GOLDEN_COMPANIES)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 표 단위
// ---------------------------------------------------------------------------

describe('parseTableUnit', () => {
  it.each([
    ['(단위 : 백만원)', '백만원', 'KRW', 1_000_000n],
    ['(단위: 원)', '원', 'KRW', 1n],
    ['단위 : 천원', '천원', 'KRW', 1_000n],
    ['백만원', '백만원', 'KRW', 1_000_000n],
    ['(단위 : 억원)', '억원', 'KRW', 100_000_000n],
    ['(단위：십억원)', '십억원', 'KRW', 1_000_000_000n],
    ['(단위 : USD)', 'USD', 'USD', 1n],
    ['(단위 : usd)', 'USD', 'USD', 1n],
    ['(단위 : US$)', 'USD', 'USD', 1n],
    ['(단위 : 천USD)', '천USD', 'USD', 1_000n],
    ['(단위 : 백만USD)', '백만USD', 'USD', 1_000_000n],
    ['(단위 : 백만원, %)', '백만원', 'KRW', 1_000_000n],
    ['  ( 단위 : 백 만 원 )  ', '백만원', 'KRW', 1_000_000n],
    ['[단위 : 천원]', '천원', 'KRW', 1_000n],
  ])('%s → %s (%s, ×%s)', (raw, label, currency, mult) => {
    expect(parseTableUnit(raw)).toEqual({ label, currency, multiplier: mult });
  });

  it.each([[''], ['(단위 : 만원)'], ['단위 : 주'], ['백만'], ['(단위 : EUR)'], ['hello']])(
    '알 수 없는 단위 %j 는 null',
    (raw) => {
      expect(parseTableUnit(raw)).toBeNull();
    },
  );
});

describe('parsePrintedNumber', () => {
  it.each([
    ['300,870,903', 300870903n],
    ['0', 0n],
    ['1234', 1234n],
    ['-1,234', -1234n],
    ['(1,234)', -1234n],
    ['△1,234', -1234n],
    ['▲1,234', -1234n],
    ['−1,234', -1234n], // U+2212
    [' 12 345 ', 12345n], // 공백은 모두 지운다
  ])('%j → %s', (raw, expected) => {
    expect(parsePrintedNumber(raw)).toBe(expected);
  });

  it('2^53 을 넘는 숫자도 정확하다', () => {
    expect(parsePrintedNumber('122,129,876,850,000,001')).toBe(122129876850000001n);
    expect(parsePrintedNumber('(9,007,199,254,740,993)')).toBe(-9007199254740993n);
  });

  it.each([
    [''],
    ['  '],
    ['1.5'],
    ['1,23'],
    ['1,2345'],
    ['abc'],
    ['(-1)'],
    ['--1'],
    ['1e5'],
    ['—'],
    ['-'],
  ])('잘못된 숫자 %j 는 null (소수·빈 값·이중 부호 거부)', (raw) => {
    expect(parsePrintedNumber(raw)).toBeNull();
  });

  it('-0 은 0 이다', () => {
    expect(parsePrintedNumber('-0')).toBe(0n);
    expect(parsePrintedNumber('(0)')).toBe(0n);
  });
});

// ---------------------------------------------------------------------------
// 허용 오차 (실행 전 고정): PASS ⇔ 2|저장값 − 골든값 × m| ≤ m
// ---------------------------------------------------------------------------

describe('compareWithTolerance', () => {
  const unit = (label: string): TableUnit => parseTableUnit(label)!;
  const cmp = (stored: bigint | null, truth: bigint | null, u: string | null, cur = 'KRW') =>
    compareWithTolerance({
      stored,
      storedCurrency: cur,
      truth,
      unit: u === null ? null : unit(u),
    });

  describe('원 단위(m=1): 정확히 일치해야 한다', () => {
    it('같으면 pass, diff 0', () => {
      expect(cmp(1234n, 1234n, '원')).toEqual({
        verdict: 'pass',
        diff: '0',
        withinOneUnit: true,
        cause: null,
      });
    });
    it('1 원 차이도 fail (허용 오차 m/2 = 0.5 보다 크다), 진단은 한 단위 이내', () => {
      expect(cmp(1235n, 1234n, '원')).toEqual({
        verdict: 'fail',
        diff: '1',
        withinOneUnit: true,
        cause: 'tolerance',
      });
      expect(cmp(1233n, 1234n, '원').verdict).toBe('fail');
    });
    it('2 원 차이는 fail 이고 한 단위 이내도 아니다', () => {
      expect(cmp(1236n, 1234n, '원')).toMatchObject({ verdict: 'fail', withinOneUnit: false });
    });
  });

  describe('백만원(m=1,000,000): 반올림 범위 ±500,000 이내', () => {
    const g = 300_870_903n; // 300,870,903 백만원
    const base = g * 1_000_000n;
    it('정확히 같으면 pass', () => {
      expect(cmp(base, g, '백만원').verdict).toBe('pass');
    });
    it.each([
      [0n, 'pass'],
      [499_999n, 'pass'],
      [500_000n, 'pass'], // 경계 포함
      [-500_000n, 'pass'],
      [500_001n, 'fail'],
      [-500_001n, 'fail'],
      [1_000_000n, 'fail'],
    ])('저장값 − 골든값×m = %s → %s', (delta, verdict) => {
      expect(cmp(base + delta, g, '백만원').verdict).toBe(verdict);
    });
    it('진단 withinOneUnit: fail 이어도 ±m 이내이면 true', () => {
      expect(cmp(base + 700_000n, g, '백만원')).toMatchObject({
        verdict: 'fail',
        withinOneUnit: true,
      });
      expect(cmp(base + 1_000_001n, g, '백만원')).toMatchObject({
        verdict: 'fail',
        withinOneUnit: false,
      });
    });
    it('diff 는 정확한 정수 문자열 (2^53 초과 포함)', () => {
      const bigG = 122_129_876_850_000_001n;
      const r = cmp(bigG * 1_000n + 123n, bigG, '천원');
      expect(r.diff).toBe('123');
      expect(r.verdict).toBe('pass');
    });
  });

  describe('천원(m=1,000)', () => {
    it('±500 이내 pass, 501 은 fail', () => {
      expect(cmp(5_000_500n, 5_000n, '천원').verdict).toBe('pass');
      expect(cmp(5_000_501n, 5_000n, '천원').verdict).toBe('fail');
    });
  });

  describe('음수 값', () => {
    it('음수 골든값 × 배수와 비교한다', () => {
      expect(cmp(-5_000_000n, -5n, '백만원').verdict).toBe('pass');
      expect(cmp(5_000_000n, -5n, '백만원').verdict).toBe('fail');
    });
  });

  describe('없음 처리', () => {
    it('양쪽 모두 없으면 n/a (세지 않음)', () => {
      expect(cmp(null, null, null)).toEqual({
        verdict: 'n/a',
        diff: null,
        withinOneUnit: null,
        cause: 'absent_both',
      });
      expect(cmp(null, null, '원').verdict).toBe('n/a');
    });
    it('저장값만 없으면 fail (absent_stored)', () => {
      expect(cmp(null, 5n, '원')).toMatchObject({ verdict: 'fail', cause: 'absent_stored' });
    });
    it('골든값만 없으면 fail (absent_truth)', () => {
      expect(cmp(5n, null, '원')).toMatchObject({ verdict: 'fail', cause: 'absent_truth' });
    });
    it('골든 단위를 모르면 fail (absent_truth)', () => {
      expect(cmp(5n, 5n, null)).toMatchObject({ verdict: 'fail', cause: 'absent_truth' });
    });
  });

  describe('통화', () => {
    it('저장 통화와 표 통화가 다르면 fail (currency)', () => {
      expect(cmp(5n, 5n, '원', 'USD')).toMatchObject({ verdict: 'fail', cause: 'currency' });
      expect(cmp(5n, 5n, 'USD', 'KRW')).toMatchObject({ verdict: 'fail', cause: 'currency' });
    });
    it('USD 표와 USD 저장값은 비교한다', () => {
      expect(cmp(1_234_567n, 1_234_567n, 'USD', 'USD').verdict).toBe('pass');
      expect(cmp(1_234_000n, 1_234n, '천USD', 'USD').verdict).toBe('pass');
    });
    it('저장 통화가 null 이면 통화 검사를 건너뛴다', () => {
      expect(
        compareWithTolerance({ stored: 5n, storedCurrency: null, truth: 5n, unit: unit('원') })
          .verdict,
      ).toBe('pass');
    });
    it('저장 통화의 앞뒤 공백은 무시한다 (char(3) 패딩 방어)', () => {
      expect(cmp(5n, 5n, '원', 'KRW ').verdict).toBe('pass');
    });
  });
});

// ---------------------------------------------------------------------------
// 정답 파일 sha256 고정 (맹검)
// ---------------------------------------------------------------------------

describe('parseTruth: sha256 고정', () => {
  const entry = {
    corpCode: '00126380',
    bsnsYear: 2025,
    fsDiv: 'CFS',
    account: 'revenue',
    status: 'present',
    value: '1,000',
    unit: '백만원',
  };
  const doc = (entries: unknown[], extra: Record<string, unknown> = {}) =>
    JSON.stringify({ v: 1, entries, ...extra });

  it('해시가 맞으면 파싱한다 (대문자 hex 도 허용)', () => {
    const text = doc([entry]);
    const h = sha256Hex(text);
    expect(parseTruth(text, h).entries).toHaveLength(1);
    expect(parseTruth(text, h.toUpperCase()).entries).toHaveLength(1);
    expect(parseTruth(new TextEncoder().encode(text), h).entries).toHaveLength(1);
  });

  it('한 글자라도 다르면 sha256 불일치로 거부한다 (정답 파일 변조)', () => {
    const text = doc([entry]);
    const h = sha256Hex(text);
    const changed = text.replace('1,000', '1,001');
    expect(() => parseTruth(changed, h)).toThrow(EvalGuardError);
    expect(() => parseTruth(changed, h)).toThrow(/sha256 불일치/);
  });

  it.each([[''], ['abc'], ['g'.repeat(64)], ['a'.repeat(63)], ['a'.repeat(65)]])(
    '형식이 아닌 기대 해시 %j 는 거부한다',
    (bad) => {
      expect(() => parseTruth(doc([entry]), bad)).toThrow(/64자리 hex/);
    },
  );

  it('같은 키가 두 번이면 거부한다', () => {
    const text = doc([entry, { ...entry, value: '2,000' }]);
    expect(() => parseTruth(text, sha256Hex(text))).toThrow(/정답 항목 중복/);
  });

  it('present 항목에 value 또는 unit 이 없으면 거부한다', () => {
    for (const e of [
      { ...entry, value: undefined },
      { ...entry, unit: undefined },
    ]) {
      const text = doc([e]);
      expect(() => parseTruth(text, sha256Hex(text))).toThrow();
    }
  });

  it('absent 항목은 value·unit 없이 허용한다', () => {
    const e = { ...entry, status: 'absent', value: undefined, unit: undefined, note: '보험사' };
    const text = doc([e]);
    expect(parseTruth(text, sha256Hex(text)).entries[0]!.status).toBe('absent');
  });

  it('엄격한 스키마: 알 수 없는 필드·잘못된 계정·잘못된 기준·빈 entries·다른 버전을 거부한다', () => {
    const bad = [
      doc([{ ...entry, extra: 1 }]),
      doc([{ ...entry, account: 'cash' }]),
      doc([{ ...entry, fsDiv: 'XFS' }]),
      doc([{ ...entry, corpCode: '123' }]),
      doc([{ ...entry, bsnsYear: 1999 }]),
      doc([]),
      JSON.stringify({ v: 2, entries: [entry] }),
      doc([entry], { surprise: true }),
    ];
    for (const text of bad) expect(() => parseTruth(text, sha256Hex(text))).toThrow();
  });

  it('truthKey 는 회사|연도|기준|계정', () => {
    expect(truthKey(entry)).toBe('00126380|2025|CFS|revenue');
  });

  it('저장소의 맹검 정답 파일은 스키마를 통과하고 48 쌍을 한 번씩 덮는다 (파일은 수정하지 않는다)', () => {
    const file = path.join(ROOT, 'docs/research/data/p3-m4-fin-golden-truth.json');
    const bytes = readFileSync(file);
    const truth = parseTruth(bytes, sha256Hex(bytes));
    expect(truth.entries).toHaveLength(48);
    const expected = new Set<string>();
    for (const c of FIN_GOLDEN_COMPANIES) {
      for (const y of FIN_GOLDEN_YEARS) {
        for (const a of FIN_GOLDEN_ACCOUNTS) {
          expected.add(truthKey({ corpCode: c.corpCode, bsnsYear: y, fsDiv: c.fsDiv, account: a }));
        }
      }
    }
    expect(new Set(truth.entries.map(truthKey))).toEqual(expected);
    // present 항목의 값과 단위는 해석 가능하다 (해석 못 하면 비교 단계에서 fail 로 샌다)
    for (const e of truth.entries) {
      if (e.status !== 'present') continue;
      expect(parsePrintedNumber(e.value!), truthKey(e)).not.toBeNull();
      expect(parseTableUnit(e.unit!), truthKey(e)).not.toBeNull();
    }
  });
});

// ---------------------------------------------------------------------------
// 개발 DB 읽기 전용 가드
// ---------------------------------------------------------------------------

describe('finGoldenReadUrl: 로컬 54339 의 dart_api 만', () => {
  const url = (o: { host?: string; port?: string; db?: string; q?: string } = {}) =>
    `postgres://dart:secret@${o.host ?? 'localhost'}:${o.port ?? '54339'}/${o.db ?? 'dart_api'}${o.q ?? ''}`;

  it.each(['localhost', '127.0.0.1'])('%s:54339/dart_api 는 허용한다', (host) => {
    const r = finGoldenReadUrl(url({ host }));
    const u = new URL(r);
    expect([u.hostname, u.port, u.pathname, u.username]).toEqual([
      host,
      '54339',
      '/dart_api',
      'dart',
    ]);
  });

  it('postgresql:// 스킴과 앞뒤 공백, sslmode 쿼리는 허용한다', () => {
    expect(() =>
      finGoldenReadUrl(`  postgresql://dart:x@localhost:54339/dart_api  `),
    ).not.toThrow();
    expect(() => finGoldenReadUrl(url({ q: '?sslmode=disable' }))).not.toThrow();
  });

  it.each([
    ['dart_api_test 거부', { db: 'dart_api_test' }],
    ['dart_api_eval 거부', { db: 'dart_api_eval' }],
    ['postgres 거부', { db: 'postgres' }],
    ['비슷한 이름 dart_api2 거부', { db: 'dart_api2' }],
    ['대소문자 다른 DART_API 거부', { db: 'DART_API' }],
    ['빈 DB 이름 거부', { db: '' }],
    ['다른 포트 5432 거부', { port: '5432' }],
    ['다른 포트 54338 거부', { port: '54338' }],
    ['원격 호스트 거부', { host: 'db.example.com' }],
    ['사설 IP 거부', { host: '10.0.0.5' }],
    ['0.0.0.0 거부', { host: '0.0.0.0' }],
    ['localhost 를 닮은 호스트 거부', { host: 'localhost.evil.com' }],
    [
      'options 매개변수(읽기 전용 우회) 거부',
      { q: '?options=-c%20default_transaction_read_only%3Doff' },
    ],
  ])('%s', (_n, o) => {
    expect(() => finGoldenReadUrl(url(o))).toThrow(EvalGuardError);
  });

  it.each([
    '?host=evil',
    '?host=evil&port=5432',
    '?hostaddr=10.0.0.5',
    '?hostaddr=',
    '?port=5432',
    '?port=',
    '?dbname=dart_api_test',
    '?dbname=',
    '?db=other',
    '?db=',
    '?user=root',
    '?options=-c%20default_transaction_read_only%3Doff',
    '?sslmode=disable&host=evil',
  ])('허용 목록 밖의 쿼리 매개변수 %s 는 거부한다', (q) => {
    expect(() => finGoldenReadUrl(url({ q }))).toThrow(EvalGuardError);
  });

  it.each(['?sslmode=disable', '?application_name=x', '?sslmode=disable&application_name=x'])(
    '허용 목록 안의 쿼리 매개변수 %s 는 허용한다',
    (q) => {
      expect(() => finGoldenReadUrl(url({ q }))).not.toThrow();
    },
  );

  it('쿼리 매개변수 거부 메시지는 비밀번호·값을 담지 않는다', () => {
    try {
      finGoldenReadUrl(url({ q: '?host=evil-host.example' }));
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(EvalGuardError);
      expect((e as Error).message).not.toContain('secret');
      expect((e as Error).message).not.toContain('evil-host');
    }
  });

  it('포트가 없으면(기본 5432) 거부한다', () => {
    expect(() => finGoldenReadUrl('postgres://dart:x@localhost/dart_api')).toThrow(EvalGuardError);
  });

  it.each([
    [undefined],
    [''],
    ['   '],
    ['not a url'],
    ['mysql://dart:x@localhost:54339/dart_api'],
    ['http://localhost:54339/dart_api'],
  ])('설정이 없거나 형식이 틀리면(%j) 거부한다', (raw) => {
    expect(() => finGoldenReadUrl(raw as string | undefined)).toThrow(EvalGuardError);
  });

  it('오류 메시지에 비밀번호가 없다', () => {
    try {
      finGoldenReadUrl(url({ host: 'evil.example', db: 'dart_api_test' }));
      throw new Error('should not reach');
    } catch (e) {
      expect(String((e as Error).message)).not.toContain('secret');
    }
  });

  it('호스트 이름 퍼센트 인코딩·사용자 정보로 위장한 URL 을 거부한다', () => {
    expect(() => finGoldenReadUrl('postgres://localhost:54339@evil.com:54339/dart_api')).toThrow(
      EvalGuardError,
    );
    expect(() => finGoldenReadUrl('postgres://dart:x@localhost:54339/dart_api%5Ftest')).toThrow(
      EvalGuardError,
    );
  });
});

describe('assertSelectOnly: SELECT 한 문장만', () => {
  it.each([
    'SELECT 1',
    'select * from fin_key_account where corp_code = $1',
    '  WITH x AS (SELECT 1) SELECT * FROM x  ',
    'SELECT k.account_key, k.amount::text FROM fin_key_account k JOIN fin_load_period p ON p.corp_code = k.corp_code',
    "SELECT current_database(), current_setting('transaction_read_only')",
    // into·set_config·pg_sleep 은 단어 경계로만 막으므로 비슷한 식별자는 막지 않는다
    'SELECT k.account_key AS into_x, k.amount AS pg_sleep_ms FROM fin_key_account k',
  ])('허용: %s', (sql) => {
    expect(() => assertSelectOnly(sql)).not.toThrow();
  });

  it.each([
    'INSERT INTO fin_key_account VALUES (1)',
    'UPDATE fin_key_account SET amount = 0',
    'DELETE FROM fin_key_account',
    'TRUNCATE fin_key_account',
    'DROP TABLE fin_key_account',
    'CREATE TABLE x (a int)',
    'ALTER TABLE x ADD COLUMN b int',
    'COPY fin_key_account TO STDOUT',
    'SET default_transaction_read_only = off',
    'RESET ALL',
    'BEGIN',
    'COMMIT',
    'ROLLBACK',
    'VACUUM',
    'GRANT ALL ON x TO y',
    'EXPLAIN ANALYZE DELETE FROM x',
    'CALL do_something()',
    'DO $$ BEGIN END $$',
  ])('거부(선두가 SELECT/WITH 가 아님 또는 금지어): %s', (sql) => {
    expect(() => assertSelectOnly(sql)).toThrow(EvalGuardError);
  });

  it.each([
    ['세미콜론으로 문장 이어붙이기', 'SELECT 1; DELETE FROM x'],
    ['끝 세미콜론도 거부', 'SELECT 1;'],
    ['줄 주석', 'SELECT 1 -- x'],
    ['블록 주석', 'SELECT /* x */ 1'],
    ['CTE 안의 쓰기', 'WITH d AS (DELETE FROM x RETURNING *) SELECT * FROM d'],
    ['CTE 안의 INSERT', 'WITH d AS (INSERT INTO x VALUES (1) RETURNING *) SELECT * FROM d'],
    ['시퀀스 변경', "SELECT nextval('s')"],
    ['백엔드 종료', 'SELECT pg_terminate_backend(1)'],
    ['잠금', 'SELECT pg_advisory_lock(1)'],
    ['서버 파일 읽기', "SELECT pg_read_file('/etc/passwd')"],
    ['FOR UPDATE 잠금', 'SELECT * FROM x FOR UPDATE'],
    ['SELECT INTO (테이블 생성)', 'SELECT 1 INTO t'],
    ['소문자 select into', 'select * into x from y'],
    ['set_config 로 세션 설정 변경', "SELECT set_config('a', 'b', false)"],
    ['대문자 SET_CONFIG', "SELECT SET_CONFIG('default_transaction_read_only', 'off', false)"],
    ['pg_sleep', 'SELECT pg_sleep(1)'],
    ['대소문자 섞은 PG_SLEEP', 'select PG_SLEEP(1)'],
    ['pg_sleep_for', "SELECT pg_sleep_for('1 second')"],
    ['대문자 PG_SLEEP_UNTIL', 'SELECT PG_SLEEP_UNTIL(now())'],
    ['소문자 pg_sleep_until', "select pg_sleep_until('tomorrow')"],
  ])('거부: %s', (_n, sql) => {
    expect(() => assertSelectOnly(sql)).toThrow(EvalGuardError);
  });

  it('빈 문자열은 거부한다', () => {
    expect(() => assertSelectOnly('')).toThrow(EvalGuardError);
    expect(() => assertSelectOnly('   ')).toThrow(EvalGuardError);
  });
});

// ---------------------------------------------------------------------------
// OpenDART 호출 상한
// ---------------------------------------------------------------------------

describe('assertCallBudget: 호출 전에 확인', () => {
  it('상한(10) 미만이면 통과, 이미 10회 썼으면 11번째 호출을 막는다', () => {
    for (const used of [0, 1, 7, 8, 9]) expect(() => assertCallBudget(used)).not.toThrow();
    expect(() => assertCallBudget(10)).toThrow(EvalGuardError);
    expect(() => assertCallBudget(11)).toThrow(EvalGuardError);
    expect(() => assertCallBudget(10)).toThrow(/상한\(10회\)/);
  });

  it('상한을 직접 지정할 수 있다', () => {
    expect(() => assertCallBudget(2, 3)).not.toThrow();
    expect(() => assertCallBudget(3, 3)).toThrow(EvalGuardError);
    expect(() => assertCallBudget(0, 0)).toThrow(EvalGuardError);
  });

  it.each([[-1], [1.5], [Number.NaN], [Number.POSITIVE_INFINITY]])(
    '잘못된 호출 수 %s 는 거부한다',
    (used) => {
      expect(() => assertCallBudget(used)).toThrow(EvalGuardError);
    },
  );

  it('예상 호출 수(8)로는 한 번도 막히지 않는다', () => {
    for (let used = 0; used < FIN_GOLDEN_EXPECTED_CALLS; used += 1) {
      expect(() => assertCallBudget(used)).not.toThrow();
    }
  });
});

// ---------------------------------------------------------------------------
// 저장값 고르기 (U2)·DB 정수
// ---------------------------------------------------------------------------

describe('storedValueFor / parseDbInteger', () => {
  const m = (o: Record<string, bigint | null>) => new Map(Object.entries(o));

  it('영업이익은 영업이익(손실) 값이 있으면 그것을, 없으면 영업이익을 쓴다 (U2)', () => {
    expect(
      storedValueFor('operating_income', m({ operating_income: 5n, operating_income_loss: 7n })),
    ).toBe(7n);
    expect(storedValueFor('operating_income', m({ operating_income: 5n }))).toBe(5n);
    expect(
      storedValueFor('operating_income', m({ operating_income: 5n, operating_income_loss: null })),
    ).toBe(5n);
    expect(storedValueFor('operating_income', m({}))).toBeNull();
  });

  it('영업이익(손실)이 0 이어도 0 을 쓴다 (falsy 로 건너뛰지 않는다)', () => {
    expect(
      storedValueFor('operating_income', m({ operating_income: 5n, operating_income_loss: 0n })),
    ).toBe(0n);
  });

  it('다른 계정은 같은 키를 그대로, 없으면 null', () => {
    expect(storedValueFor('revenue', m({ revenue: 9n }))).toBe(9n);
    expect(storedValueFor('revenue', m({}))).toBeNull();
    expect(storedValueFor('total_assets', m({ total_assets: null }))).toBeNull();
  });

  it.each([
    ['123', 123n],
    ['-5', -5n],
    [' 7 ', 7n],
    [9007199254740993n, 9007199254740993n],
    [42, 42n],
    [null, null],
    [undefined, null],
    ['1.5', null],
    ['abc', null],
    ['', null],
  ])('parseDbInteger(%s) → %s', (v, expected) => {
    expect(parseDbInteger(v)).toBe(expected);
  });
});

// ---------------------------------------------------------------------------
// 0회 교차 확인
// ---------------------------------------------------------------------------

describe('교차 확인: fin_raw_statement 응답 금액 고르기', () => {
  it('5 개 계정의 XBRL id 와 sj_div', () => {
    expect(CROSSCHECK_ACCOUNTS.map((a) => [a.key, a.accountId])).toEqual([
      ['total_assets', 'ifrs-full_Assets'],
      ['total_liabilities', 'ifrs-full_Liabilities'],
      ['total_equity', 'ifrs-full_Equity'],
      ['revenue', 'ifrs-full_Revenue'],
      ['net_income', 'ifrs-full_ProfitLoss'],
    ]);
  });

  it.each([
    ['1,234', 1234n],
    ['-5', -5n],
    ['  7 ', 7n],
    ['', null],
    ['-', null],
    ['1.5', null],
    [12, null],
    [null, null],
  ])('parseRawAmount(%j) → %s', (v, expected) => {
    expect(parseRawAmount(v)).toBe(expected);
  });

  const row = (sj: string, id: string, th: string, fr: string, detail?: string) => ({
    sj_div: sj,
    account_id: id,
    account_detail: detail,
    thstrm_amount: th,
    frmtrm_amount: fr,
  });

  it('account_id 가 같은 첫 행의 당기·전기를 읽는다', () => {
    const body = { list: [row('BS', 'ifrs-full_Assets', '300', '200')] };
    expect(pickRawAmounts(body, 'ifrs-full_Assets', ['BS'])).toEqual({
      thstrm: 300n,
      frmtrm: 200n,
      found: true,
    });
  });

  it('sjDivs 순서가 우선: IS 에 없고 CIS 에 있으면 CIS 를 쓴다', () => {
    const body = { list: [row('CIS', 'ifrs-full_ProfitLoss', '5', '4')] };
    expect(pickRawAmounts(body, 'ifrs-full_ProfitLoss', ['IS', 'CIS'])).toMatchObject({
      thstrm: 5n,
      found: true,
    });
    const both = {
      list: [
        row('CIS', 'ifrs-full_ProfitLoss', '5', '4'),
        row('IS', 'ifrs-full_ProfitLoss', '9', '8'),
      ],
    };
    expect(pickRawAmounts(both, 'ifrs-full_ProfitLoss', ['IS', 'CIS']).thstrm).toBe(9n);
  });

  it('account_detail 이 있는 세부 행은 건너뛴다', () => {
    const body = {
      list: [
        row('BS', 'ifrs-full_Equity', '1', '1', '지배기업 소유주지분'),
        row('BS', 'ifrs-full_Equity', '10', '9', '-'),
      ],
    };
    expect(pickRawAmounts(body, 'ifrs-full_Equity', ['BS']).thstrm).toBe(10n);
    const onlyDetail = { list: [row('BS', 'ifrs-full_Equity', '1', '1', '지배기업 소유주지분')] };
    expect(pickRawAmounts(onlyDetail, 'ifrs-full_Equity', ['BS']).found).toBe(false);
  });

  it('없거나 형식이 이상한 본문은 found=false, 금액 null', () => {
    const none = { thstrm: null, frmtrm: null, found: false };
    for (const body of [
      null,
      undefined,
      'x',
      {},
      { list: 'x' },
      { list: [] },
      { list: [null, 1] },
    ]) {
      expect(pickRawAmounts(body, 'ifrs-full_Assets', ['BS'])).toEqual(none);
    }
  });

  it('금액 칸이 비면 found 이지만 금액은 null (n/a 로 센다)', () => {
    const body = { list: [row('BS', 'ifrs-full_Assets', '', '5')] };
    expect(pickRawAmounts(body, 'ifrs-full_Assets', ['BS'])).toEqual({
      thstrm: null,
      frmtrm: 5n,
      found: true,
    });
  });
});

// ---------------------------------------------------------------------------
// 추출 범위·단위 문장
// ---------------------------------------------------------------------------

describe('절 제목', () => {
  it.each([
    ['2. 연결재무제표', true],
    ['4. 재무제표', true],
    ['2.연결 재무제표', true],
    ['10. 재무제표', true],
    ['3. 연결재무제표 주석', false],
    ['5. 재무제표 주석', false],
    ['1. 요약재무정보', false],
    ['재무제표', false],
    ['2-1. 연결 재무상태표', false],
  ])('isStatementSectionHeading(%j) → %s', (t, expected) => {
    expect(isStatementSectionHeading(t)).toBe(expected);
  });

  it.each([
    ['3. 연결재무제표 주석', true],
    ['IV. 이사의 경영진단 및 분석의견', true],
    ['X. 그 밖에 투자자 보호를 위하여 필요한 사항', true],
    ['2-1. 연결 재무상태표', false],
    ['단위 : 원', false],
    ['3.', false],
  ])('isSectionBoundaryHeading(%j) → %s', (t, expected) => {
    expect(isSectionBoundaryHeading(t)).toBe(expected);
  });
});

describe('isUnitLine / isUnitStatement (골든 fetch 의 추출기 수정)', () => {
  it('isUnitLine: 단위 : 가 있으면 true', () => {
    expect(isUnitLine('(단위 : 백만원)')).toBe(true);
    expect(isUnitLine('(단위: 원)')).toBe(true);
    expect(isUnitLine('(단위：USD)')).toBe(true);
    expect(isUnitLine('매출액 | 1')).toBe(false);
    expect(isUnitLine('단위')).toBe(false);
  });

  it('칸 하나짜리 표 행의 (단위 : 백만원) 은 단위 문장이다 — DART 는 단위를 표 행으로 싣는다', () => {
    expect(isUnitStatement('table_row', '(단위 : 백만원)')).toBe(true);
    expect(isUnitStatement('table_row', '(단위 : USD)')).toBe(true);
  });

  it('칸이 여러 개인 계정 행(기본주당이익 (단위 : 원) | …)은 단위 문장이 아니다', () => {
    expect(isUnitStatement('table_row', '기본주당이익 (단위 : 원) | 5,000 | 4,000')).toBe(false);
    expect(isUnitStatement('table_row', '(단위 : 원) | 1 | 2')).toBe(false);
  });

  it('표가 아닌 문단·제목의 (단위 : 원) 은 단위 문장이다', () => {
    expect(isUnitStatement('para', '(단위 : 원)')).toBe(true);
    expect(isUnitStatement('heading', '(단위 : 천원)')).toBe(true);
    expect(isUnitStatement('para', '금액의 단위 : 원 으로 표시한다')).toBe(true);
  });

  it('단위 표시가 없는 행은 어떤 종류든 false', () => {
    expect(isUnitStatement('table_row', '자산총계 | 1,000 | 900')).toBe(false);
    expect(isUnitStatement('table_row', '자산총계')).toBe(false);
    expect(isUnitStatement('para', '재무제표 본문')).toBe(false);
    expect(isUnitStatement('heading', '2. 연결재무제표')).toBe(false);
  });

  it('전각 콜론·NFKC 정규화도 단위 문장으로 인식한다', () => {
    expect(isUnitStatement('table_row', '(단위：백만원)')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 호출 상한을 실제 가드 fetch 에 적용했을 때 (eval:fin fetch 단계의 구성과 같다)
// ---------------------------------------------------------------------------

describe('가드 fetch: OpenDART origin 만, 상한 10회 (HTTP 시도마다 센다)', () => {
  const DART = 'https://opendart.example';
  const setup = () => {
    const calls: Array<{ url: string; redirect?: string }> = [];
    const base = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      calls.push({ url: String(input), redirect: init?.redirect });
      return new Response('ok');
    }) as typeof fetch;
    const counter = newFetchCounter();
    const guarded = makeGuardedFetch(
      base,
      { ollama: '', dart: DART },
      counter,
      FIN_GOLDEN_MAX_CALLS,
    );
    return { calls, counter, guarded };
  };

  it('10 번째 호출까지는 통과하고 11 번째는 네트워크로 나가기 전에 막힌다', async () => {
    const { calls, counter, guarded } = setup();
    for (let i = 0; i < FIN_GOLDEN_MAX_CALLS; i += 1) {
      await guarded(`${DART}/api/document.xml?n=${i}`);
    }
    expect(counter.dart).toBe(10);
    await expect(guarded(`${DART}/api/document.xml?n=11`)).rejects.toThrow(EvalGuardError);
    expect(counter.dart).toBe(10);
    expect(counter.blocked).toBe(1);
    expect(calls).toHaveLength(10);
  });

  it('OpenDART 가 아닌 호스트·다른 포트·다른 스킴은 호출 수를 쓰지 않고 막힌다', async () => {
    const { calls, counter, guarded } = setup();
    for (const url of [
      'https://evil.example/x',
      'https://opendart.example:8443/x',
      'http://opendart.example/x',
      'http://localhost:11434/api/generate',
    ]) {
      await expect(guarded(url)).rejects.toThrow(EvalGuardError);
    }
    expect(counter.dart).toBe(0);
    expect(counter.blocked).toBe(4);
    expect(calls).toHaveLength(0);
  });

  it('통과한 요청은 redirect: error 를 강제한다 (허용 origin 밖으로 나가지 못하게)', async () => {
    const { calls, guarded } = setup();
    await guarded(`${DART}/api/document.xml`, { redirect: 'follow' });
    expect(calls[0]!.redirect).toBe('error');
  });
});
