// P4-4·P4-5: 지분 응답 행 정규화(rows.ts) — 행 검증(다른 회사·접수번호·날짜·중복), 합계 행 표시, 거부 수, D4 이름 키,
// raw 정리, DS002 내용 해시의 안정성(같은 응답이면 같은 해시, 값이 바뀌면 다른 해시).
import { describe, expect, it } from 'vitest';
import {
  normalizeFilingMetaRows,
  normalizeHolderChangeRows,
  normalizeHolderRows,
  normalizeMajorStockRows,
  normalizeShareTotalRows,
  ownershipContentSha256,
  sanitizeRawRow,
} from '@/core/ownership/rows';
import { holderNameKey } from '@/lib/ownership';
import { changeRow, code, d001Item, holderRow, majorRow, totalRow } from '../../support/ownership';

const CORP = code(7);

describe('holderNameKey (D4 키)', () => {
  it.each([
    ['주식회사 가나다', '(주)가나다'],
    ['㈜가나다', '(주)가나다'], // NFKC 로 ㈜ → (주)
    ['(주) 가나다', '(주)가나다'],
    ['가 나  다', '가나다'],
    ['ＡＢＣ　홀딩스', 'ABC홀딩스'], // 전각 → 반각, 전각 공백 제거
    ['홍길동', '홍길동'],
  ])('%j → %j', (name, key) => {
    expect(holderNameKey(name)).toBe(key);
  });

  it('표기만 다른 같은 주주는 같은 키다', () => {
    expect(holderNameKey('주식회사 합성홀딩스')).toBe(holderNameKey('㈜합성홀딩스'));
  });
});

describe('normalizeMajorStockRows', () => {
  it('정상 행: 정확 정수·정확 소수·날짜·D4 키, 거부 0', () => {
    const r = normalizeMajorStockRows([majorRow(7, 1, { repror: '주식회사 합성' })], {
      corpCode: CORP,
    });
    expect(r.rejectedCount).toBe(0);
    expect(r.droppedRows).toBe(0);
    expect(r.minRceptDt).toBe('2026-03-10');
    expect(r.hadInvalidRceptNo).toBe(false);
    const row = r.rows[0]!;
    expect(row).toMatchObject({
      rceptNo: majorRow(7, 1).rcept_no,
      rceptDt: '2026-03-10',
      reportTp: '일반',
      repror: '주식회사 합성',
      reprorKey: '(주)합성',
      stkqy: 1234567n,
      stkqyIrds: 10000n,
      stkrt: '5.25',
      stkrtIrds: '0.10',
      ctrStkqy: null, // '-' 는 null (0 이 아니다)
      ctrStkrt: null,
      reportResn: '단순 투자 목적',
      rejectedFields: 0,
    });
  });

  it('값 형식 오류는 그 값만 null + 거부로 세고 행은 남긴다 (0 으로 바꾸지 않는다)', () => {
    const r = normalizeMajorStockRows(
      [majorRow(7, 1, { stkqy: '자사주소각', stkrt: 'abc', stkqyIrds: '-' })],
      { corpCode: CORP },
    );
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({
      stkqy: null,
      stkrt: null,
      stkqyIrds: null,
      rejectedFields: 2,
    });
    expect(r.rejectedCount).toBe(2);
    expect(r.droppedRows).toBe(0);
  });

  it('음수 증감은 부호를 유지한다', () => {
    const r = normalizeMajorStockRows(
      [majorRow(7, 1, { stkqyIrds: '-120,000', stkrtIrds: '-1.50' })],
      { corpCode: CORP },
    );
    expect(r.rows[0]).toMatchObject({ stkqyIrds: -120000n, stkrtIrds: '-1.50' });
  });

  it('다른 회사 행·접수번호가 틀린 행·접수일이 틀린 행·중복 접수번호는 버리고 거부로 센다', () => {
    const good = majorRow(7, 1);
    const r = normalizeMajorStockRows(
      [
        good,
        { ...majorRow(7, 2), corp_code: code(8) }, // 다른 회사
        { ...majorRow(7, 3), rcept_no: '123' }, // 접수번호 형식 오류
        { ...majorRow(7, 4), rcept_dt: '2026-02-30' }, // 달력에 없는 날짜
        { ...majorRow(7, 5), rcept_dt: '-' }, // 접수일 없음
        { ...good, stkqy: '1' }, // 같은 접수번호 두 번째 → 버림
      ],
      { corpCode: CORP },
    );
    expect(r.rows.map((x) => x.rceptNo)).toEqual([good.rcept_no]);
    expect(r.droppedRows).toBe(5);
    expect(r.rejectedCount).toBe(5);
    // 첫 행이 이긴다 (중복의 두 번째 값으로 덮지 않는다)
    expect(r.rows[0]!.stkqy).toBe(1234567n);
  });

  it('접수번호를 읽지 못한 행(같은 회사)이 있으면 hadInvalidRceptNo, 다른 회사 행이면 아니다', () => {
    const bad = normalizeMajorStockRows([majorRow(7, 1), { ...majorRow(7, 2), rcept_no: 'x' }], {
      corpCode: CORP,
    });
    expect(bad.hadInvalidRceptNo).toBe(true);
    const other = normalizeMajorStockRows(
      [majorRow(7, 1), { ...majorRow(7, 2), corp_code: code(9), rcept_no: 'x' }],
      { corpCode: CORP },
    );
    expect(other.hadInvalidRceptNo).toBe(false);
  });

  it.each([
    ['형식이 다른 날짜', '2026.03.10'],
    ['빈 값', ''],
    ['달력에 없는 날짜', '2026-02-30'],
    ['값 없음 표기', '-'],
  ])(
    '접수번호는 맞지만 접수일을 읽지 못한 같은 회사 행(%s)은 hadUnreadableOwnRow 이고 hadInvalidRceptNo 는 아니다',
    (_label, rceptDt) => {
      const r = normalizeMajorStockRows(
        [majorRow(7, 1), { ...majorRow(7, 2), rcept_dt: rceptDt }],
        { corpCode: CORP },
      );
      expect(r.rows).toHaveLength(1);
      expect(r.droppedRows).toBe(1);
      expect(r.hadUnreadableOwnRow).toBe(true);
      expect(r.hadInvalidRceptNo).toBe(false);
    },
  );

  it('접수번호가 틀린 같은 회사 행은 hadUnreadableOwnRow 도 true 다', () => {
    const r = normalizeMajorStockRows([majorRow(7, 1), { ...majorRow(7, 2), rcept_no: 'x' }], {
      corpCode: CORP,
    });
    expect(r.hadInvalidRceptNo).toBe(true);
    expect(r.hadUnreadableOwnRow).toBe(true);
  });

  it('중복 접수번호·다른 회사 행만 버렸다면 hadUnreadableOwnRow 는 false 다 (첫 복사본이 present 에 남는다)', () => {
    const good = majorRow(7, 1);
    const r = normalizeMajorStockRows(
      [
        good,
        { ...good, stkqy: '1' }, // 중복 → 버리지만 첫 복사본이 남는다
        { ...majorRow(7, 2), corp_code: code(9), rcept_dt: 'broken' }, // 다른 회사: 날짜가 틀려도 상관없다
      ],
      { corpCode: CORP },
    );
    expect(r.droppedRows).toBe(2);
    expect(r.hadUnreadableOwnRow).toBe(false);
    expect(r.hadInvalidRceptNo).toBe(false);
  });

  it('중복 접수번호의 두 번째 행은 날짜가 틀려도 중복으로 먼저 걸러져 hadUnreadableOwnRow 를 켜지 않는다', () => {
    const good = majorRow(7, 1);
    const r = normalizeMajorStockRows([good, { ...good, rcept_dt: 'broken' }], { corpCode: CORP });
    expect(r.rows).toHaveLength(1);
    expect(r.hadUnreadableOwnRow).toBe(false);
  });

  it('모든 행을 읽었다면 hadUnreadableOwnRow 는 false 다', () => {
    const r = normalizeMajorStockRows([majorRow(7, 1), majorRow(7, 2)], { corpCode: CORP });
    expect(r.hadUnreadableOwnRow).toBe(false);
  });

  it('corp_code 필드가 없는 행은 요청한 회사의 행으로 본다', () => {
    const { corp_code: _c, ...noCorp } = majorRow(7, 1);
    expect(normalizeMajorStockRows([noCorp], { corpCode: CORP }).rows).toHaveLength(1);
  });

  it('minRceptDt 는 남은 행 중 가장 이른 접수일이다 (행이 없으면 null)', () => {
    const r = normalizeMajorStockRows(
      [majorRow(7, 1, { rceptDt: '2026-03-12' }), majorRow(7, 2, { rceptDt: '2025-11-01' })],
      { corpCode: CORP },
    );
    expect(r.minRceptDt).toBe('2025-11-01');
    expect(normalizeMajorStockRows([], { corpCode: CORP }).minRceptDt).toBeNull();
  });

  it('보고 사유는 2000자(코드 포인트)로 자른다', () => {
    const r = normalizeMajorStockRows([majorRow(7, 1, { reportResn: '가'.repeat(2500) })], {
      corpCode: CORP,
    });
    expect(Array.from(r.rows[0]!.reportResn!)).toHaveLength(2000);
  });

  it('raw 는 문자열 값만 남기고(숫자·불리언은 문자열로, null·객체·배열은 뺀다) NUL 을 정리한다', () => {
    const row = {
      ...majorRow(7, 1),
      repror: '합성\u0000이름',
      n: 5 as unknown as string,
      b: true as unknown as string,
      nul: null as unknown as string,
      obj: { a: 1 } as unknown as string,
      arr: [1] as unknown as string,
    };
    const raw = sanitizeRawRow(row);
    expect(raw.repror).toBe('합성이름');
    expect(raw.n).toBe('5');
    expect(raw.b).toBe('true');
    expect(raw).not.toHaveProperty('nul');
    expect(raw).not.toHaveProperty('obj');
    expect(raw).not.toHaveProperty('arr');
    expect(Object.values(raw).every((v) => typeof v === 'string')).toBe(true);
  });

  it("raw 의 '__proto__' 키도 일반 속성으로만 남고 프로토타입을 바꾸지 않는다", () => {
    const evil = JSON.parse('{"__proto__":"x","a":"1"}') as Record<string, string>;
    const raw = sanitizeRawRow(evil);
    expect(Object.getPrototypeOf(raw)).toBe(Object.prototype);
    expect(Object.keys(raw).sort()).toEqual(['__proto__', 'a']);
  });
});

describe('normalizeFilingMetaRows (D001)', () => {
  it('정상 항목: 기본 보고서명·정정 여부, 접수일 YYYYMMDD → YYYY-MM-DD', () => {
    const r = normalizeFilingMetaRows(
      [d001Item(7, 1), d001Item(7, 2, { report_nm: '[기재정정]주식등의대량보유상황보고서(일반)' })],
      { corpCode: CORP },
    );
    expect(r.rejectedCount).toBe(0);
    expect(r.rows).toHaveLength(2);
    expect(r.rows[0]).toMatchObject({ rceptDt: '2019-03-05', isAmendment: false });
    expect(r.rows[1]).toMatchObject({ isAmendment: true });
    expect(r.rows[1]!.baseReportNm).toBe(r.rows[0]!.baseReportNm);
  });

  it('발행 회사가 다른 항목·접수번호/접수일/보고서명이 틀린 항목·중복은 버린다', () => {
    const ok = d001Item(7, 1);
    const r = normalizeFilingMetaRows(
      [
        ok,
        { ...d001Item(7, 2), corp_code: code(8) },
        { ...d001Item(7, 3), rcept_no: 'bad' },
        { ...d001Item(7, 4), rcept_dt: '20190230' },
        { ...d001Item(7, 5), report_nm: '' },
        { ...ok },
      ],
      { corpCode: CORP },
    );
    expect(r.rows).toHaveLength(1);
    expect(r.rejectedCount).toBe(5);
    expect(r.hadInvalidRceptNo).toBe(true);
    expect(r.hadUnreadableOwnRow).toBe(true);
  });

  it.each([
    ['접수일 형식 오류', { rcept_dt: '2019.03.05' }],
    ['접수일 빈 값', { rcept_dt: '' }],
    ['접수일 달력에 없음', { rcept_dt: '20190230' }],
    ['보고서명 빈 값', { report_nm: '' }],
    ['보고서명 공백뿐', { report_nm: '   ' }],
  ])(
    '접수번호는 맞지만 %s 인 같은 회사 항목은 hadUnreadableOwnRow 이고 hadInvalidRceptNo 는 아니다',
    (_label, over) => {
      const r = normalizeFilingMetaRows([d001Item(7, 1), d001Item(7, 2, over)], {
        corpCode: CORP,
      });
      expect(r.rows).toHaveLength(1);
      expect(r.rejectedCount).toBe(1);
      expect(r.hadUnreadableOwnRow).toBe(true);
      expect(r.hadInvalidRceptNo).toBe(false);
    },
  );

  it('중복 접수번호·다른 회사 항목만 버렸다면 hadUnreadableOwnRow 는 false 다', () => {
    const ok = d001Item(7, 1);
    const r = normalizeFilingMetaRows(
      [ok, { ...ok }, { ...d001Item(7, 2), corp_code: code(8), rcept_dt: 'broken' }],
      { corpCode: CORP },
    );
    expect(r.rows).toHaveLength(1);
    expect(r.rejectedCount).toBe(2);
    expect(r.hadUnreadableOwnRow).toBe(false);
  });

  it('접수번호가 틀린 같은 회사 항목은 hadUnreadableOwnRow 도 true 다', () => {
    const r = normalizeFilingMetaRows([d001Item(7, 1), { ...d001Item(7, 2), rcept_no: 'bad' }], {
      corpCode: CORP,
    });
    expect(r.hadInvalidRceptNo).toBe(true);
    expect(r.hadUnreadableOwnRow).toBe(true);
  });
});

describe('DS002 정규화', () => {
  it('hyslr: 합계 행(계·합계·소계) 표시, seq 는 남은 행 순서, 정확 숫자, 이름 키', () => {
    const r = normalizeHolderRows(
      [
        holderRow(7, 2025, 1, { nm: '주식회사 합성' }),
        holderRow(7, 2025, 2, { nm: '홍 길동', co: '1,000', rt: '0.5%' }),
        holderRow(7, 2025, 3, { nm: '계', co: '2,100,000', rt: '21.75' }),
        holderRow(7, 2025, 4, { nm: '합 계' }),
        holderRow(7, 2025, 5, { nm: '소계' }),
      ],
      { corpCode: CORP },
    );
    expect(r.rows.map((x) => x.seq)).toEqual([0, 1, 2, 3, 4]);
    expect(r.rows.map((x) => x.isTotal)).toEqual([false, false, true, true, true]);
    expect(r.rows[0]).toMatchObject({
      nm: '주식회사 합성',
      nmKey: '(주)합성',
      relate: '본인',
      stockKnd: '보통주',
      bsisPosesnStockCo: 1000000n,
      bsisPosesnStockQotaRt: '10.50',
      trmendPosesnStockCo: 1100000n,
      trmendPosesnStockQotaRt: '11.25',
    });
    expect(r.rows[1]).toMatchObject({ bsisPosesnStockQotaRt: '0.5', bsisPosesnStockCo: 1000n });
    expect(r.header.rowCount).toBe(5);
    expect(r.header.rceptNo).toBe(holderRow(7, 2025, 1).rcept_no);
    expect(r.header.stlmDt).toBe('2025-12-31');
    expect(r.header.contentSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('hyslr: 성명이 빈 행·다른 회사 행·접수번호가 틀린 행은 버리고 거부로 센다 (남은 행의 seq 는 연속)', () => {
    const r = normalizeHolderRows(
      [
        holderRow(7, 2025, 1),
        holderRow(7, 2025, 2, { nm: '' }),
        holderRow(7, 2025, 3, { nm: '-' }),
        { ...holderRow(7, 2025, 4), corp_code: code(8) },
        { ...holderRow(7, 2025, 5), rcept_no: 'zz' },
        holderRow(7, 2025, 6),
      ],
      { corpCode: CORP },
    );
    expect(r.rows.map((x) => x.seq)).toEqual([0, 1]);
    expect(r.header.rejectedCount).toBe(4);
  });

  it('hyslr: 값 형식 오류는 그 값만 null + 거부 (행은 남김)', () => {
    const r = normalizeHolderRows([holderRow(7, 2025, 1, { co: '자사주소각', rt: '-' })], {
      corpCode: CORP,
    });
    expect(r.rows[0]).toMatchObject({
      bsisPosesnStockCo: null,
      trmendPosesnStockCo: null,
      bsisPosesnStockQotaRt: null,
    });
    expect(r.header.rejectedCount).toBe(2); // 주식 수 두 칸만 거부 ('-' 는 거부 아님)
  });

  it('hyslr_chg: 변동일·보유 수·비율을 해석하고 stlm_dt 를 머리에 둔다', () => {
    const r = normalizeHolderChangeRows(
      [changeRow(7, 2025, 1), changeRow(7, 2025, 2, { change_on: '2025년 3월 4일' })],
      {
        corpCode: CORP,
      },
    );
    expect(r.rows[0]).toMatchObject({
      changeOn: '2025-06-02',
      mxmmShrholdrNm: '합성대주주1',
      posesnStockCo: 2000000n,
      qotaRt: '12.5',
      changeCause: '장내매수',
      rm: null,
    });
    expect(r.rows[1]!.changeOn).toBe('2025-03-04');
    expect(r.header.stlmDt).toBe('2025-12-31');
  });

  it('stock_tot: 주식 수 열을 정확 정수로 해석하고 구분(se)을 정규화한다', () => {
    const r = normalizeShareTotalRows(
      [totalRow(7, 2025, '보통\n주'), totalRow(7, 2025, '합계', { redc: '(주1) 100' })],
      { corpCode: CORP },
    );
    expect(r.rows[0]).toMatchObject({
      se: '보통 주',
      isuStockTotqy: 10000000n,
      nowToDcrsStockTotqy: null,
      istcTotqy: 9500000n,
      tesstkCo: 500000n,
    });
    expect(r.rows[1]!.redc).toBe(100n);
  });

  it('남은 행이 없으면 머리의 rceptNo·contentSha256 은 null 이다', () => {
    const r = normalizeShareTotalRows([{ ...totalRow(7, 2025, '보통주'), corp_code: code(9) }], {
      corpCode: CORP,
    });
    expect(r.rows).toHaveLength(0);
    expect(r.header).toMatchObject({ rceptNo: null, contentSha256: null, rejectedCount: 1 });
  });

  it('머리의 접수번호는 남은 행 중 가장 큰(최신) 접수번호다', () => {
    const older = holderRow(7, 2025, 1, { rceptNo: '20260101000001' });
    const newer = holderRow(7, 2025, 2, { rceptNo: '20260401000009' });
    const r = normalizeHolderRows([older, newer], { corpCode: CORP });
    expect(r.header.rceptNo).toBe('20260401000009');
  });
});

describe('내용 해시 안정성 (P4-4: 같은 응답이면 같은 해시)', () => {
  const rowsA = () => [holderRow(7, 2025, 1), holderRow(7, 2025, 2)];

  it('같은 응답은 같은 해시다 (정규화를 두 번 해도 같다)', () => {
    const a = normalizeHolderRows(rowsA(), { corpCode: CORP }).header.contentSha256;
    const b = normalizeHolderRows(rowsA(), { corpCode: CORP }).header.contentSha256;
    expect(a).toBe(b);
  });

  it('원본 행의 키 순서가 달라도 같은 해시다 (정규 JSON 은 키를 정렬한다)', () => {
    const reorder = (r: Record<string, string>) =>
      Object.fromEntries(Object.entries(r).reverse()) as Record<string, string>;
    const a = normalizeHolderRows(rowsA(), { corpCode: CORP }).header.contentSha256;
    const b = normalizeHolderRows(rowsA().map(reorder), { corpCode: CORP }).header.contentSha256;
    expect(a).toBe(b);
  });

  it('값이 하나라도 바뀌면(정정) 해시가 달라진다', () => {
    const base = normalizeHolderRows(rowsA(), { corpCode: CORP }).header.contentSha256;
    const changedValue = normalizeHolderRows(
      [holderRow(7, 2025, 1, { co: '1,000,001' }), holderRow(7, 2025, 2)],
      { corpCode: CORP },
    ).header.contentSha256;
    const changedRcept = normalizeHolderRows(
      [holderRow(7, 2025, 1, { rceptNo: '20260601000001' }), holderRow(7, 2025, 2)],
      { corpCode: CORP },
    ).header.contentSha256;
    expect(changedValue).not.toBe(base);
    expect(changedRcept).not.toBe(base);
  });

  it('행 순서가 바뀌면 해시가 달라진다 (seq 가 응답 순서)', () => {
    const a = normalizeHolderRows(rowsA(), { corpCode: CORP }).header.contentSha256;
    const b = normalizeHolderRows(rowsA().reverse(), { corpCode: CORP }).header.contentSha256;
    expect(a).not.toBe(b);
  });

  it('ownershipContentSha256: bigint 는 문자열로 직렬화되고 stlmDt 도 해시에 들어간다', () => {
    expect(ownershipContentSha256([{ v: 1n }], '2025-12-31')).toBe(
      ownershipContentSha256([{ v: 1n }], '2025-12-31'),
    );
    expect(ownershipContentSha256([{ v: 1n }], '2025-12-31')).not.toBe(
      ownershipContentSha256([{ v: 1n }], '2024-12-31'),
    );
    expect(ownershipContentSha256([{ v: 1n }], null)).not.toBe(
      ownershipContentSha256([{ v: 2n }], null),
    );
  });
});
