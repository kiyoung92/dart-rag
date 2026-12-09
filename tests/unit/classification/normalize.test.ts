// AC12 (단위) + ADR-014: report_nm 정규화
import { describe, expect, it } from 'vitest';
import { normalizeReportName } from '@/core/classify/normalize';

describe('normalizeReportName', () => {
  it('후행 공백 패딩을 제거한다', () => {
    const n = normalizeReportName('기업설명회(IR)개최              ');
    expect(n).toMatchObject({
      base: '기업설명회(IR)개최',
      detail: null,
      prefixes: [],
      isAmendment: false,
    });
  });

  it('패딩 뒤 자유 텍스트는 detail 로 분리하고 기본 이름에는 포함하지 않는다', () => {
    const n = normalizeReportName('기타경영사항(자율공시)              (배당기준일 변경 안내)');
    expect(n.base).toBe('기타경영사항(자율공시)');
    expect(n.detail).toBe('(배당기준일 변경 안내)');
    const m = normalizeReportName('권리락              (유상증자)');
    expect(m.base).toBe('권리락');
    expect(m.detail).toBe('(유상증자)');
  });

  it('detail 안의 단일 공백은 보존하고 연속 공백은 한 칸으로 줄인다', () => {
    const n = normalizeReportName('투자판단관련주요경영사항              (항암 신약  후보물질)');
    expect(n.detail).toBe('(항암 신약 후보물질)');
  });

  it.each([['기재정정'], ['첨부정정'], ['첨부추가'], ['정정명령부과']])(
    '[%s] 접두는 정정이다',
    (prefix) => {
      const n = normalizeReportName(`[${prefix}]주요사항보고서(유상증자결정)`);
      expect(n).toMatchObject({
        isAmendment: true,
        prefixes: [prefix],
        base: '주요사항보고서(유상증자결정)',
        display: `[${prefix}]주요사항보고서(유상증자결정)`,
      });
    },
  );

  it('[발행조건확정], [연장결정] 은 정정이 아니며 라벨로만 보존한다', () => {
    for (const p of ['발행조건확정', '연장결정']) {
      const n = normalizeReportName(`[${p}]증권신고서(지분증권)`);
      expect(n.isAmendment, p).toBe(false);
      expect(n.prefixes).toEqual([p]);
      expect(n.base).toBe('증권신고서(지분증권)');
    }
  });

  it('접두가 겹쳐 있으면 모두 모으고 하나라도 정정이면 정정이다', () => {
    const n = normalizeReportName('[정정명령부과][기재정정]주요사항보고서(회사합병결정)');
    expect(n.prefixes).toEqual(['정정명령부과', '기재정정']);
    expect(n.isAmendment).toBe(true);
    expect(n.base).toBe('주요사항보고서(회사합병결정)');
    expect(n.display).toBe('[정정명령부과][기재정정]주요사항보고서(회사합병결정)');
  });

  it('접두와 이름 사이 공백은 제거한다', () => {
    const n = normalizeReportName('[기재정정] 주요사항보고서(감자결정)');
    expect(n.base).toBe('주요사항보고서(감자결정)');
  });

  it('이름 중간의 대괄호(접두가 아님)는 건드리지 않는다', () => {
    const n = normalizeReportName('대규모기업집단현황공시[분기별공시(개별회사용)]');
    expect(n.prefixes).toEqual([]);
    expect(n.isAmendment).toBe(false);
    expect(n.base).toBe('대규모기업집단현황공시[분기별공시(개별회사용)]');
  });

  it('가운뎃점 변형을 하나로 통일한다', () => {
    for (const dot of ['ㆍ', '·', '‧', '•', '∙', '・', '･']) {
      expect(normalizeReportName(`주식교환${dot}이전결정`).base).toBe('주식교환·이전결정');
    }
  });

  it('NFC 로 정규화한다 (분해형 한글 입력)', () => {
    const decomposed = '감자결정'.normalize('NFD');
    expect(decomposed).not.toBe('감자결정');
    expect(normalizeReportName(decomposed).base).toBe('감자결정');
  });

  it('NBSP/전각 공백도 공백으로 취급한다', () => {
    const n = normalizeReportName('감자결정  　(안내)');
    expect(n.base).toBe('감자결정');
    expect(n.detail).toBe('(안내)');
  });

  it('종속회사/자회사 변형(공백 유무)을 모두 인식한다', () => {
    expect(normalizeReportName('현금ㆍ현물배당결정(자회사의 주요경영사항)  ').isSubsidiary).toBe(
      true,
    );
    expect(normalizeReportName('유형자산처분결정(종속회사의주요경영사항)').isSubsidiary).toBe(true);
    expect(normalizeReportName('유상증자결정').isSubsidiary).toBe(false);
  });

  it('빈 문자열/공백/비정상 입력에서 예외를 던지지 않는다', () => {
    expect(normalizeReportName('').base).toBe('');
    expect(normalizeReportName('   ').base).toBe('');
    expect(normalizeReportName(undefined as unknown as string).base).toBe('');
    expect(normalizeReportName('[기재정정]').base).toBe('');
  });

  it('정규화는 멱등이다 (display 를 다시 정규화해도 같은 기본 이름)', () => {
    const once = normalizeReportName('[기재정정]기타경영사항(자율공시)              (안내)');
    const twice = normalizeReportName(once.display);
    expect(twice.base).toBe(once.base);
    expect(twice.prefixes).toEqual(once.prefixes);
  });

  // B1: 접두 뒤 공백이 패딩으로 오인되어 기본 이름이 비던 문제
  describe('접두 뒤 공백 (B1)', () => {
    it('접두와 이름 사이에 공백이 2칸 이상 있어도 기본 이름이 유지된다', () => {
      const n = normalizeReportName('[기재정정]  주요사항보고서(유상증자결정)');
      expect(n).toMatchObject({
        base: '주요사항보고서(유상증자결정)',
        prefixes: ['기재정정'],
        isAmendment: true,
        detail: null,
        display: '[기재정정]주요사항보고서(유상증자결정)',
      });
    });

    it('접두 뒤 긴 공백 + 이름 + 패딩 + 자유 텍스트: 이름과 detail 이 올바르게 나뉜다', () => {
      const n = normalizeReportName(
        '[기재정정]              주요사항보고서(유상증자결정)              (정정 안내)',
      );
      expect(n.base).toBe('주요사항보고서(유상증자결정)');
      expect(n.detail).toBe('(정정 안내)');
      expect(n.prefixes).toEqual(['기재정정']);
    });

    it('접두가 여러 개이고 사이사이 공백이 있어도 모두 모은다', () => {
      const n = normalizeReportName('[정정명령부과]  [기재정정]   주요사항보고서(회사합병결정)');
      expect(n.prefixes).toEqual(['정정명령부과', '기재정정']);
      expect(n.base).toBe('주요사항보고서(회사합병결정)');
      expect(n.isAmendment).toBe(true);
    });

    it('NBSP/전각 공백이 접두 뒤에 끼어도 같다', () => {
      const n = normalizeReportName('[첨부정정]\u00A0\u00A0\u3000주요사항보고서(감자결정)');
      expect(n.base).toBe('주요사항보고서(감자결정)');
      expect(n.isAmendment).toBe(true);
    });

    it('접두만 있으면 기본 이름은 빈 문자열 (예외 없음)', () => {
      expect(normalizeReportName('[기재정정]   ').base).toBe('');
      expect(normalizeReportName('[기재정정]').prefixes).toEqual(['기재정정']);
    });

    it('접두가 없는 이름의 패딩 분리는 그대로 동작한다 (회귀)', () => {
      const n = normalizeReportName('권리락              (유상증자)');
      expect(n.base).toBe('권리락');
      expect(n.detail).toBe('(유상증자)');
    });
  });
});
