// M5-15/M5-16/M5-17: 요약 출력 검증 (P5 — 인용별 제외, 첫 출현 문단 대응, 오프셋)
import { describe, expect, it } from 'vitest';
import { validateSummaryOutput, normalizeQuote } from '@/core/summaries/validate';
import type { SourceParagraph } from '@/core/summaries/prompt';

const P: SourceParagraph[] = [
  { fileName: 'a.xml', paraId: 'p00000', text: '유상증자 결정' },
  { fileName: 'a.xml', paraId: 'p00001', text: '보통주식 1,000,000주를 발행합니다.' },
  { fileName: 'a.xml', paraId: 'p00002', text: '발행가액 | 5,000원 | 비고' },
  { fileName: 'a.xml', paraId: 'p00003', text: '구분 | 내용 | 비고' },
  { fileName: 'a.xml', paraId: 'p00004', text: '구분 | 내용 | 비고' }, // 반복된 표 머리글
  { fileName: 'b.xml', paraId: 'p00000', text: '첨부 문서의 한 문단입니다.' },
];
const out = (bullets: unknown) => JSON.stringify({ bullets });
const ok = (text: string, quotes: string[]) => ({ text, quotes });
const run = (json: string, stop: string | null = 'stop') => validateSummaryOutput(json, stop, P);

describe('검증 통과 (M5-15)', () => {
  it('유효한 인용은 {fileName, paraId, charStart, charEnd, quote} 로 대응되고 오프셋이 문단을 정확히 가리킨다', () => {
    const r = run(out([ok('1백만주를 신규 발행한다', ['1,000,000주를 발행합니다'])]));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const c = r.bullets[0]!.citations[0]!;
    expect(c).toMatchObject({
      fileName: 'a.xml',
      paraId: 'p00001',
      quote: '1,000,000주를 발행합니다',
    });
    const para = P.find((p) => p.paraId === c.paraId && p.fileName === c.fileName)!;
    expect(para.text.slice(c.charStart, c.charEnd)).toBe(c.quote);
    expect(r.droppedCitations).toBe(0);
    expect(r.droppedBullets).toBe(0);
  });

  it('표 행 안의 구간도 인용할 수 있다 (한 행 안)', () => {
    const r = run(out([ok('발행가액은 5,000원', ['발행가액 | 5,000원'])]));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.bullets[0]!.citations[0]!.paraId).toBe('p00002');
  });

  it('다른 파일의 문단도 대응된다', () => {
    const r = run(out([ok('첨부', ['첨부 문서의 한 문단입니다'])]));
    expect(r.ok).toBe(true);
    if (r.ok)
      expect(r.bullets[0]!.citations[0]).toMatchObject({ fileName: 'b.xml', paraId: 'p00000' });
  });

  it('글머리표 1~5개, 글머리표당 인용 1~3개, 글머리표 300자까지는 통과 (경계)', () => {
    const q = ['보통주식 1,000,000주를', '발행가액 | 5,000원', '유상증자 결정'];
    const five = Array.from({ length: 5 }, (_, i) => ok(`요약 ${i}`, [q[i % 3]!]));
    expect(run(out(five)).ok).toBe(true);
    expect(run(out([ok('가'.repeat(300), q)])).ok).toBe(true);
  });

  it('여러 문단이 같은 구절을 가지면 입력 순서상 첫 문단에 대응한다 (반복된 표 머리글)', () => {
    const r = run(out([ok('표 머리글', ['구분 | 내용 | 비고'])]));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.bullets[0]!.citations[0]!.paraId).toBe('p00003');
  });

  it('인용의 공백·NBSP 차이와 앞의 [라벨] 은 정규화로 흡수한다', () => {
    const r = run(out([ok('요약', ['[p00001]  보통주식 1,000,000주를   발행합니다.'])]));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.bullets[0]!.citations[0]!.quote).toBe('보통주식 1,000,000주를 발행합니다.');
  });

  it('normalizeQuote: NFC + 공백 정규화 + 앞 라벨 제거 ("[f1.p00012]" 형식 포함)', () => {
    expect(normalizeQuote('[f1.p00012] 가나다라마')).toBe('가나다라마');
    expect(normalizeQuote('  [p00001]가나다라마  ')).toBe('가나다라마');
    expect(normalizeQuote('한글'.normalize('NFD') + ' 문장')).toBe('한글 문장');
  });

  it('글머리표 텍스트는 정규화되어 저장된다', () => {
    const r = run(out([ok('  앞뒤   공백\n정리  ', ['유상증자 결정'])]));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.bullets[0]!.text).toBe('앞뒤 공백 정리');
  });

  it('같은 글머리표 안의 중복 인용은 하나만 남기고 제외 수에 넣지 않는다', () => {
    const r = run(out([ok('요약', ['유상증자 결정', '유상증자  결정'])]));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.bullets[0]!.citations).toHaveLength(1);
      expect(r.droppedCitations).toBe(0);
    }
  });
});

describe('P5: 유효하지 않은 인용은 버리고 글머리표는 남긴다 (M5-16)', () => {
  it('조작된 인용 1개만 버리고, 나머지 인용이 있으면 글머리표를 유지한다', () => {
    const r = run(out([ok('요약', ['보통주식 1,000,000주를', '존재하지 않는 조작된 구절입니다'])]));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.bullets).toHaveLength(1);
      expect(r.bullets[0]!.citations).toHaveLength(1);
      expect(r.droppedCitations).toBe(1);
      expect(r.droppedBullets).toBe(0);
    }
  });

  it('인용이 모두 무효인 글머리표는 버리고, 하나라도 남으면 ready', () => {
    const r = run(
      out([ok('나쁨', ['조작된 구절 하나입니다']), ok('좋음', ['발행가액 | 5,000원'])]),
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.bullets.map((b) => b.text)).toEqual(['좋음']);
      expect(r.droppedCitations).toBe(1);
      expect(r.droppedBullets).toBe(1);
    }
  });

  it('남은 글머리표가 없으면 no_valid_citations (제외 수 포함)', () => {
    const r = run(out([ok('가', ['조작 1번 구절입니다']), ok('나', ['조작 2번 구절입니다'])]));
    expect(r).toEqual({
      ok: false,
      code: 'no_valid_citations',
      droppedCitations: 2,
      droppedBullets: 2,
    });
  });

  it('5자 미만·300자 초과 인용은 무효', () => {
    const long = '가'.repeat(301);
    const r = run(out([ok('가', ['유상증자 결정']), ok('나', ['유상']), ok('다', [long])]));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.bullets.map((b) => b.text)).toEqual(['가']);
      expect(r.droppedCitations).toBe(2);
      expect(r.droppedBullets).toBe(2);
    }
  });

  it('두 문단에 걸친 인용(줄바꿈 포함)은 무효', () => {
    const r = run(out([ok('가', ['유상증자 결정 보통주식 1,000,000주를'])]));
    expect(r.ok).toBe(false);
  });

  it('5자 정확히는 유효 (경계)', () => {
    expect('1,000'.length).toBe(5);
    expect(run(out([ok('가', ['1,000'])])).ok).toBe(true);
    expect('1,00'.length).toBe(4);
    expect(run(out([ok('가', ['1,00'])])).ok).toBe(false);
  });
});

describe('엄격 검증 실패 (M5-17)', () => {
  it('JSON 이 아니면 invalid_json', () => {
    expect(run('이건 JSON 이 아닙니다')).toMatchObject({ ok: false, code: 'invalid_json' });
    expect(run('')).toMatchObject({ ok: false, code: 'invalid_json' });
  });

  it('형식이 다르면 schema_mismatch', () => {
    expect(run('{}')).toMatchObject({ ok: false, code: 'schema_mismatch' });
    expect(run('[]')).toMatchObject({ ok: false, code: 'schema_mismatch' });
    expect(run(out([{ text: 1, quotes: [] }]))).toMatchObject({ code: 'schema_mismatch' });
    expect(run(out([{ text: '가', quotes: '문자열' }]))).toMatchObject({ code: 'schema_mismatch' });
  });

  it('글머리표 0개/6개는 bullet_count', () => {
    expect(run(out([]))).toMatchObject({ ok: false, code: 'bullet_count' });
    const six = Array.from({ length: 6 }, () => ok('가', ['유상증자 결정']));
    expect(run(out(six))).toMatchObject({ ok: false, code: 'bullet_count' });
  });

  it('글머리표 텍스트가 비었거나 300자를 넘으면 bullet_length', () => {
    expect(run(out([ok('   ', ['유상증자 결정'])]))).toMatchObject({ code: 'bullet_length' });
    expect(run(out([ok('가'.repeat(301), ['유상증자 결정'])]))).toMatchObject({
      code: 'bullet_length',
    });
  });

  it('글머리표당 인용이 0개/4개면 citation_count', () => {
    expect(run(out([ok('가', [])]))).toMatchObject({ code: 'citation_count' });
    expect(
      run(
        out([
          ok('가', [
            '유상증자 결정',
            '발행가액 | 5,000원',
            '보통주식 1,000,000주를',
            '구분 | 내용 | 비고',
          ]),
        ]),
      ),
    ).toMatchObject({ code: 'citation_count' });
  });

  it('stopReason 이 refusal 이면 본문과 무관하게 refusal', () => {
    expect(run(out([ok('가', ['유상증자 결정'])]), 'refusal')).toMatchObject({
      ok: false,
      code: 'refusal',
    });
  });

  it('max_tokens 로 잘려 JSON 이 깨지면 invalid_json', () => {
    expect(run('{"bullets":[{"text":"가","quotes":["유상', 'max_tokens')).toMatchObject({
      code: 'invalid_json',
    });
  });
});
