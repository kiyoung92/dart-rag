// P3-M3 (P3-5 analog): 전체 재무제표 응답 행 → 저장 행 정규화 (순수 함수)
// 금액은 정확 정수 문자열/null, 응답 순서 보존, 길이·구분·회사 검증, 비표준 계정 개수(ADR-090), 통화·접수번호 규칙
import { describe, expect, it } from 'vitest';
import { normalizeFullStatementRows } from '@/core/financials/full-rows';
import type { DartFullStatementRow } from '@/core/opendart/types';
import { NON_STANDARD_ID, fullRceptNo, fullRowsFor } from '../../support/fin-full';

const CORP = '00000007';
const rowsOf = (over: Array<Record<string, string>>) => over as unknown as DartFullStatementRow[];
const base = (over: Record<string, string> = {}): Record<string, string> => ({
  ...fullRowsFor(7)[0]!,
  ...over,
});
const norm = (rows: Array<Record<string, string>>) =>
  normalizeFullStatementRows(rowsOf(rows), { corpCode: CORP });

describe('정상 응답', () => {
  it('응답 순서를 그대로 두고 { sj, id, nm, detail, ord, amt } 로 바꾼다', () => {
    const res = norm(fullRowsFor(7));
    const src = fullRowsFor(7);
    expect(res.rows).toHaveLength(src.length);
    expect(res.rows.map((r) => r.id)).toEqual(src.map((r) => r.account_id));
    expect(res.rows.map((r) => r.sj)).toEqual(src.map((r) => r.sj_div));
    expect(res.rows[0]).toEqual({
      sj: 'BS',
      id: 'ifrs-full_Assets',
      nm: '자산총계',
      detail: '-',
      ord: 1,
      amt: expect.stringMatching(/^[0-9]+$/),
    });
    expect(res.rejectedCount).toBe(0);
    expect(res.rceptNo).toBe(fullRceptNo(7));
    expect(res.currency).toBe('KRW');
  });

  it('금액은 콤마를 뗀 정확 정수 "문자열"이다 (JSON 숫자가 아니다)', () => {
    const res = norm([base({ thstrm_amount: '1,234,567,890' })]);
    expect(res.rows[0]!.amt).toBe('1234567890');
    expect(typeof res.rows[0]!.amt).toBe('string');
  });

  it('2^53 + 1 (9007199254740993) 도 정확히 보존한다', () => {
    const res = norm([base({ thstrm_amount: '9,007,199,254,740,993' })]);
    expect(res.rows[0]!.amt).toBe('9007199254740993');
    // Number 로 바꾸면 2^53 을 넘는 값이 반올림되므로 문자열로 둔다
    expect(BigInt(res.rows[0]!.amt!)).toBe(2n ** 53n + 1n);
  });

  it('음수 금액은 부호를 유지한다', () => {
    expect(norm([base({ thstrm_amount: '-1,500' })]).rows[0]!.amt).toBe('-1500');
    expect(norm([base({ thstrm_amount: '-42' })]).rows[0]!.amt).toBe('-42');
  });

  it('int64 경계 값은 받아들이고 경계 밖은 null + 거부로 센다', () => {
    expect(norm([base({ thstrm_amount: '9223372036854775807' })]).rows[0]!.amt).toBe(
      '9223372036854775807',
    );
    expect(norm([base({ thstrm_amount: '-9223372036854775808' })]).rows[0]!.amt).toBe(
      '-9223372036854775808',
    );
    const over = norm([base({ thstrm_amount: '9223372036854775808' })]);
    expect(over.rows[0]!.amt).toBeNull();
    expect(over.rejectedCount).toBe(1);
    expect(over.rows).toHaveLength(1); // 행은 남기고 금액만 비운다
  });
});

describe("값 없음('', '-')과 형식 오류는 0 이 아니라 null", () => {
  it.each([[''], ['-'], ['  ']])('%j → amt null, 거부 아님', (raw) => {
    const res = norm([base({ thstrm_amount: raw })]);
    expect(res.rows[0]!.amt).toBeNull();
    expect(res.rejectedCount).toBe(0);
  });

  it.each([['12.5'], ['abc'], ['1,23'], ['--5'], ['1e9'], ['NaN'], ['Infinity']])(
    '형식 오류 %j → amt null, rejectedCount +1, 행은 유지',
    (raw) => {
      const res = norm([base({ thstrm_amount: raw })]);
      expect(res.rows).toHaveLength(1);
      expect(res.rows[0]!.amt).toBeNull();
      expect(res.rows[0]!.amt).not.toBe('0');
      expect(res.rejectedCount).toBe(1);
    },
  );

  it('thstrm_amount 필드가 문자열이 아니면 값 없음으로 본다', () => {
    const res = norm([{ ...base(), thstrm_amount: undefined as unknown as string }]);
    expect(res.rows[0]!.amt).toBeNull();
  });
});

describe('행 거부 (rejectedCount)', () => {
  it('요청한 회사가 아닌 행, 알 수 없는 sj_div, 빈 계정명은 버린다', () => {
    const res = norm([
      base(),
      base({ corp_code: '00000008' }),
      base({ sj_div: 'XYZ' }),
      base({ account_nm: '   ' }),
    ]);
    expect(res.rows).toHaveLength(1);
    expect(res.rejectedCount).toBe(3);
  });

  it('길이 상한(id 300, nm 200, detail 500)을 넘는 행은 버리고 경계 값은 받아들인다', () => {
    const ok = norm([
      base({ account_id: 'a'.repeat(300) }),
      base({ account_nm: '가'.repeat(200) }),
      base({ account_detail: 'd'.repeat(500) }),
    ]);
    expect(ok.rows).toHaveLength(3);
    expect(ok.rejectedCount).toBe(0);
    const over = norm([
      base({ account_id: 'a'.repeat(301) }),
      base({ account_nm: '가'.repeat(201) }),
      base({ account_detail: 'd'.repeat(501) }),
    ]);
    expect(over.rows).toHaveLength(0);
    expect(over.rejectedCount).toBe(3);
  });

  it('SCE 를 포함한 5개 구분(BS/IS/CIS/CF/SCE)을 모두 받아들인다', () => {
    const res = norm(fullRowsFor(7));
    expect([...new Set(res.rows.map((r) => r.sj))]).toEqual(['BS', 'IS', 'CIS', 'CF', 'SCE']);
  });

  it('빈 입력은 빈 결과 (rceptNo·currency null)', () => {
    expect(norm([])).toMatchObject({
      rows: [],
      rceptNo: null,
      currency: null,
      mainRowCount: 0,
      nonstandardCount: 0,
      rejectedCount: 0,
    });
  });
});

describe('ord · 계정 이름 처리', () => {
  it('ord 는 숫자 문자열이면 정수, 아니면 null (표시 순서는 배열 순서)', () => {
    const res = norm([
      base({ ord: '12' }),
      base({ ord: 'x' }),
      base({ ord: '' }),
      base({ ord: '123456' }),
    ]);
    expect(res.rows.map((r) => r.ord)).toEqual([12, null, null, null]);
  });

  it('앞뒤 공백은 제거하고 계정 이름의 HTML 은 변환하지 않고 그대로 둔다 (렌더링 쪽이 텍스트로 처리)', () => {
    const res = norm([base({ account_nm: '  <script>alert(1)</script>  ' })]);
    expect(res.rows[0]!.nm).toBe('<script>alert(1)</script>');
  });
});

describe('비표준 계정 개수 (ADR-090)', () => {
  it('주요 재무제표(BS/IS/CIS/CF) 행만 센다. SCE 는 분모·분자에서 모두 뺀다', () => {
    const rows = fullRowsFor(7); // BS 4(비표준 1), IS 2, CIS 2, CF 1, SCE 2
    const res = norm(rows);
    expect(res.mainRowCount).toBe(rows.filter((r) => r.sj_div !== 'SCE').length);
    expect(res.nonstandardCount).toBe(1);
    expect(res.rows.some((r) => r.id === NON_STANDARD_ID)).toBe(true);
  });

  it("'dart_' 접두 ID 는 표준, 그 밖은 비표준이다", () => {
    const res = norm([
      base({ account_id: 'dart_OperatingIncomeLoss' }),
      base({ account_id: 'ifrs-full_Assets' }),
      base({ account_id: 'custom_X' }),
      base({ account_id: '' }),
      base({ account_id: NON_STANDARD_ID, sj_div: 'SCE' }), // SCE 는 세지 않는다
    ]);
    expect(res.mainRowCount).toBe(4);
    expect(res.nonstandardCount).toBe(2);
  });
});

describe('접수번호·통화', () => {
  it('스냅숏 rcept_no 는 형식이 맞는 첫 행의 값이고 다른 접수번호 행 수를 센다', () => {
    const res = norm([
      base({ rcept_no: '20260301000071' }),
      base({ rcept_no: '20260301000072' }),
      base({ rcept_no: '20260301000071' }),
    ]);
    expect(res.rceptNo).toBe('20260301000071');
    expect(res.mixedRceptRows).toBe(1);
  });

  it('형식이 틀린 rcept_no 는 건너뛰고 다음 유효 값을 쓴다 (모두 틀리면 null)', () => {
    expect(norm([base({ rcept_no: 'bad' }), base({ rcept_no: '20260301000071' })]).rceptNo).toBe(
      '20260301000071',
    );
    expect(norm([base({ rcept_no: 'bad' })]).rceptNo).toBeNull();
  });

  it('통화는 첫 유효 행의 값이고, 다른 통화의 행만 cur 를 가진다', () => {
    const res = norm([
      base({ currency: 'USD' }),
      base({ currency: 'USD' }),
      base({ currency: 'KRW' }),
    ]);
    expect(res.currency).toBe('USD');
    expect(res.rows.map((r) => r.cur)).toEqual([undefined, undefined, 'KRW']);
  });

  it('통화 형식이 틀리면(소문자·빈 값) 무시한다', () => {
    const res = norm([base({ currency: 'usd' }), base({ currency: '' })]);
    expect(res.currency).toBeNull();
    expect(res.rows.every((r) => r.cur === undefined)).toBe(true);
  });
});
