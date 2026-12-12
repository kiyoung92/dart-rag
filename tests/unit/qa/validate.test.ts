// P2-M3-6/7 (D5, D6, D7): Q&A 출력 검증 — 구조 위반, 근거 없음, 인용별 제외, 숫자 경고
import { describe, expect, it } from 'vitest';
import { validateQaOutput } from '@/core/qa/validate';
import type { SourceParagraph } from '@/core/summaries/prompt';
import { matchQuotes } from '@/core/summaries/validate';

const P: SourceParagraph[] = [
  { fileName: 'a.xml', paraId: 'p00000', text: '반도체 부문 매출액은 35,000,016,135원입니다.' },
  { fileName: 'a.xml', paraId: 'p00001', text: '보통주식 1,000,000주를 발행합니다.' },
  { fileName: 'a.xml', paraId: 'p00002', text: '구분 | 내용 | 비고' },
  { fileName: 'a.xml', paraId: 'p00003', text: '구분 | 내용 | 비고' },
  { fileName: 'b.xml', paraId: 'p00000', text: '첨부 문서의 한 문단입니다.' },
];
const out = (statements: unknown, answerable = true) => JSON.stringify({ answerable, statements });
const st = (text: string, quotes: string[]) => ({ text, quotes });
const run = (json: string, stop: string | null = 'stop') => validateQaOutput(json, stop, P);

describe('validation_failed (구조 위반)', () => {
  it('중단 사유 refusal → refusal (JSON 이 유효해도)', () => {
    expect(run(out([st('가', ['보통주식 1,000,000주를'])]), 'refusal')).toEqual({
      kind: 'validation_failed',
      code: 'refusal',
    });
  });

  it('JSON 이 아니면 invalid_json', () => {
    expect(run('죄송합니다. 답변할 수 없습니다.')).toEqual({
      kind: 'validation_failed',
      code: 'invalid_json',
    });
    expect(run('')).toMatchObject({ code: 'invalid_json' });
  });

  it.each([
    ['배열', '[]'],
    ['answerable 누락', JSON.stringify({ statements: [] })],
    ['statements 누락', JSON.stringify({ answerable: true })],
    ['answerable 이 문자열', JSON.stringify({ answerable: 'yes', statements: [] })],
    ['요약 스키마(bullets)', JSON.stringify({ bullets: [] })],
    [
      'quotes 가 문자열',
      JSON.stringify({ answerable: true, statements: [{ text: 'a', quotes: 'x' }] }),
    ],
    ['text 누락', JSON.stringify({ answerable: true, statements: [{ quotes: ['abcde'] }] })],
  ])('형식 불일치(%s) → schema_mismatch', (_n, json) => {
    expect(run(json)).toEqual({ kind: 'validation_failed', code: 'schema_mismatch' });
  });

  it('문장이 6개 이상이면 statement_count (5개는 통과)', () => {
    const q = ['보통주식 1,000,000주를', '구분 | 내용 | 비고'];
    const make = (n: number) =>
      out(Array.from({ length: n }, (_, i) => st(`문장 ${i}`, [q[i % 2]!])));
    expect(run(make(5)).kind).toBe('ready');
    expect(run(make(6))).toEqual({ kind: 'validation_failed', code: 'statement_count' });
  });

  it('정규화한 문장이 비었거나(공백만) 300자를 넘으면 statement_length (300자는 통과)', () => {
    const q = ['보통주식 1,000,000주를'];
    expect(run(out([st('   ', q)]))).toEqual({
      kind: 'validation_failed',
      code: 'statement_length',
    });
    expect(run(out([st('가'.repeat(300), q)])).kind).toBe('ready');
    expect(run(out([st('가'.repeat(301), q)]))).toEqual({
      kind: 'validation_failed',
      code: 'statement_length',
    });
  });

  it('문장 길이는 공백을 정리한 뒤로 센다 (연속 공백이 많아도 정리 후 300자면 통과)', () => {
    const text = `${'가'.repeat(150)}${' '.repeat(40)}${'나'.repeat(149)}`;
    expect(run(out([st(text, ['보통주식 1,000,000주를'])])).kind).toBe('ready');
  });

  it('인용이 0개이거나 4개 이상이면 citation_count (1~3개는 통과)', () => {
    expect(run(out([st('가', [])]))).toEqual({ kind: 'validation_failed', code: 'citation_count' });
    const four = [
      '보통주식 1,000,000주를',
      '구분 | 내용 | 비고',
      '첨부 문서의 한 문단',
      '반도체 부문 매출액은',
    ];
    expect(run(out([st('가', four)]))).toEqual({
      kind: 'validation_failed',
      code: 'citation_count',
    });
    expect(run(out([st('가', four.slice(0, 3))])).kind).toBe('ready');
  });

  it('구조 위반은 문장 하나만 어겨도 전체가 validation_failed 다', () => {
    const good = st('정상', ['보통주식 1,000,000주를']);
    expect(run(out([good, st('가', [])]))).toMatchObject({
      kind: 'validation_failed',
      code: 'citation_count',
    });
  });
});

describe('no_evidence', () => {
  it('answerable=false → model_no_evidence (문장은 무시, 구조 위반이 있어도 먼저 판정)', () => {
    expect(run(out([], false))).toEqual({
      kind: 'no_evidence',
      code: 'model_no_evidence',
      droppedCitations: 0,
      droppedStatements: 0,
    });
    expect(run(out([st('가', ['보통주식 1,000,000주를'])], false))).toMatchObject({
      kind: 'no_evidence',
      code: 'model_no_evidence',
    });
    // 6개 문장이 있어도 answerable=false 면 statement_count 가 아니다
    expect(
      run(
        out(
          Array.from({ length: 6 }, () => st('x', [])),
          false,
        ),
      ),
    ).toMatchObject({
      code: 'model_no_evidence',
    });
  });

  it('answerable=true 인데 문장이 0개여도 model_no_evidence', () => {
    expect(run(out([], true))).toMatchObject({ kind: 'no_evidence', code: 'model_no_evidence' });
  });

  it('모든 인용이 프롬프트에 없는 구절이면 no_valid_citations (버린 수 포함)', () => {
    const r = run(
      out([
        st('조작 1', ['존재하지 않는 조작된 인용 구절입니다']),
        st('조작 2', ['역시 존재하지 않는 구절입니다', '또 다른 가짜 구절입니다']),
      ]),
    );
    expect(r).toEqual({
      kind: 'no_evidence',
      code: 'no_valid_citations',
      droppedCitations: 3,
      droppedStatements: 2,
    });
  });
});

describe('ready (D5·D6: 인용별 제외, 문장 제외)', () => {
  it('유효 인용은 {fileName, paraId, charStart, charEnd, quote} 이고 오프셋이 문단을 정확히 가리킨다', () => {
    const r = run(
      out([st('반도체 부문 매출액은 약 350억 원이다', ['매출액은 35,000,016,135원입니다'])]),
    );
    expect(r.kind).toBe('ready');
    if (r.kind !== 'ready') return;
    const c = r.statements[0]!.citations[0]!;
    expect(c).toMatchObject({ fileName: 'a.xml', paraId: 'p00000' });
    const para = P.find((p) => p.fileName === c.fileName && p.paraId === c.paraId)!;
    expect(para.text.slice(c.charStart, c.charEnd)).toBe(c.quote);
    expect(r.droppedCitations).toBe(0);
    expect(r.droppedStatements).toBe(0);
  });

  it('프롬프트에 없는 구절은 버리고, 유효 인용이 남은 문장은 유지한다 (droppedCitations)', () => {
    const r = run(
      out([st('보통주를 발행한다', ['보통주식 1,000,000주를', '존재하지 않는 조작된 인용 구절'])]),
    );
    expect(r.kind).toBe('ready');
    if (r.kind !== 'ready') return;
    expect(r.statements).toHaveLength(1);
    expect(r.statements[0]!.citations).toHaveLength(1);
    expect(r.droppedCitations).toBe(1);
    expect(r.droppedStatements).toBe(0);
  });

  it('인용이 모두 무효인 문장만 버리고 나머지는 ready (partial: droppedStatements)', () => {
    const r = run(
      out([
        st('유효한 문장', ['보통주식 1,000,000주를']),
        st('조작된 문장', ['존재하지 않는 조작된 인용 구절']),
      ]),
    );
    expect(r.kind).toBe('ready');
    if (r.kind !== 'ready') return;
    expect(r.statements.map((s) => s.text)).toEqual(['유효한 문장']);
    expect(r.droppedStatements).toBe(1);
    expect(r.droppedCitations).toBe(1);
  });

  it('앞의 [라벨] 은 떼고 비교한다 (라벨을 복사해 와도 인용으로 인정)', () => {
    const r = run(out([st('발행', ['[f1.p00001] 보통주식 1,000,000주를 발행합니다.'])]));
    expect(r.kind).toBe('ready');
    if (r.kind === 'ready') {
      expect(r.statements[0]!.citations[0]).toMatchObject({ paraId: 'p00001', charStart: 0 });
    }
  });

  it('같은 문장 안 중복 인용은 하나만 남기고 제외 수에 넣지 않는다', () => {
    const r = run(out([st('발행', ['보통주식 1,000,000주를', '보통주식 1,000,000주를'])]));
    expect(r.kind).toBe('ready');
    if (r.kind === 'ready') {
      expect(r.statements[0]!.citations).toHaveLength(1);
      expect(r.droppedCitations).toBe(0);
    }
  });

  it('여러 문단에 같은 구절이 있으면 프롬프트 순서상 처음 문단에 대응한다', () => {
    const r = run(out([st('표', ['구분 | 내용 | 비고'])]));
    expect(r.kind).toBe('ready');
    if (r.kind === 'ready') expect(r.statements[0]!.citations[0]!.paraId).toBe('p00002');
  });

  it('다른 파일의 문단도 대응된다', () => {
    const r = run(out([st('첨부', ['첨부 문서의 한 문단입니다'])]));
    expect(r.kind).toBe('ready');
    if (r.kind === 'ready') {
      expect(r.statements[0]!.citations[0]).toMatchObject({ fileName: 'b.xml', paraId: 'p00000' });
    }
  });

  it('5자 미만·300자 초과 인용은 버린다', () => {
    const r = run(out([st('가', ['보통주식 1,000,000주를', '보통주'])]));
    expect(r.kind).toBe('ready');
    if (r.kind === 'ready') expect(r.droppedCitations).toBe(1);
    const long = run(out([st('가', ['보통주식 1,000,000주를', '가'.repeat(301)])]));
    expect(long.kind).toBe('ready');
    if (long.kind === 'ready') expect(long.droppedCitations).toBe(1);
  });

  it('여러 문단에 걸친 구절은 한 문단의 부분 문자열이 아니므로 버린다', () => {
    const r = run(out([st('가', ['1,000,000주를 발행합니다. 구분 | 내용'])]));
    expect(r).toMatchObject({ kind: 'no_evidence', code: 'no_valid_citations' });
  });

  it('문장 텍스트는 정규화(공백 정리)한 값이 저장 대상이다', () => {
    const r = run(out([st('  보통주를   발행\n한다  ', ['보통주식 1,000,000주를'])]));
    expect(r.kind).toBe('ready');
    if (r.kind === 'ready') expect(r.statements[0]!.text).toBe('보통주를 발행 한다');
  });
});

describe('D7 숫자 경고', () => {
  it('문장 숫자가 검증된 인용에 모두 있으면 경고 없음', () => {
    const r = run(out([st('발행 주식은 1,000,000주이다', ['보통주식 1,000,000주를 발행합니다'])]));
    expect(r.kind).toBe('ready');
    if (r.kind === 'ready') {
      expect(r.statements[0]!.numberWarning).toBe(false);
      expect(r.numberWarnings).toBe(0);
    }
  });

  it('"약 35,000억 원" 처럼 인용에 없는 숫자는 경고만 달고 문장은 유지한다', () => {
    const r = run(out([st('매출액은 약 35,000억 원이다', ['매출액은 35,000,016,135원입니다'])]));
    expect(r.kind).toBe('ready');
    if (r.kind === 'ready') {
      expect(r.statements).toHaveLength(1);
      expect(r.statements[0]!.numberWarning).toBe(true);
      expect(r.numberWarnings).toBe(1);
      expect(r.droppedStatements).toBe(0);
    }
  });

  it('숫자 검사는 유효한 인용만 쓴다 (무효 인용에 있는 숫자는 근거가 아니다)', () => {
    // 문장의 7777 은 무효 인용에만 있다
    const r = run(
      out([st('값은 7777 이다', ['보통주식 1,000,000주를', '7777 이라는 가짜 구절입니다'])]),
    );
    expect(r.kind).toBe('ready');
    if (r.kind === 'ready') expect(r.statements[0]!.numberWarning).toBe(true);
  });

  it('numberWarnings 는 경고가 달린 문장 수다', () => {
    const r = run(
      out([
        st('주식은 2,000,000주', ['보통주식 1,000,000주를']),
        st('주식은 1,000,000주', ['보통주식 1,000,000주를']),
        st('매출 123원', ['매출액은 35,000,016,135원입니다']),
      ]),
    );
    expect(r.kind).toBe('ready');
    if (r.kind === 'ready') {
      expect(r.statements.map((s) => s.numberWarning)).toEqual([true, false, true]);
      expect(r.numberWarnings).toBe(2);
    }
  });
});

describe('D7 숫자 맥락 전달 (validateQaOutput 의 numberContext)', () => {
  const json = out([
    st('2025년 매출액 35,000,016,135원', ['반도체 부문 매출액은 35,000,016,135원']),
  ]);

  it('맥락이 없으면 인용에 없는 연도 때문에 경고다', () => {
    const r = run(json);
    expect(r.kind).toBe('ready');
    if (r.kind === 'ready') expect(r.statements[0]!.numberWarning).toBe(true);
  });

  it('fiscalYear 가 연도와 같으면 경고가 없다', () => {
    const r = validateQaOutput(json, 'stop', P, { fiscalYear: '2025' });
    expect(r.kind).toBe('ready');
    if (r.kind === 'ready') {
      expect(r.statements[0]!.numberWarning).toBe(false);
      expect(r.numberWarnings).toBe(0);
    }
  });

  it('질문에 연도가 있으면 경고가 없다', () => {
    const r = validateQaOutput(json, 'stop', P, { question: '2025년 매출액은?' });
    expect(r.kind).toBe('ready');
    if (r.kind === 'ready') expect(r.statements[0]!.numberWarning).toBe(false);
  });

  it('다른 사업연도면 여전히 경고다', () => {
    const r = validateQaOutput(json, 'stop', P, { fiscalYear: '2024', question: '매출액은?' });
    expect(r.kind).toBe('ready');
    if (r.kind === 'ready') expect(r.statements[0]!.numberWarning).toBe(true);
  });

  it('조·억 합성 수 문장도 맥락을 넘겨 경고 없이 통과한다', () => {
    const paras: SourceParagraph[] = [
      { fileName: 'a.xml', paraId: 'p00000', text: 'DS 부문 | 반도체 | 1,301,282 | 39.0%' },
    ];
    const j = out([
      st('2025년 DS 부문 매출은 130조 1,282억원 (39%)', ['DS 부문 | 반도체 | 1,301,282 | 39.0%']),
    ]);
    const r = validateQaOutput(j, 'stop', paras, { fiscalYear: '2025' });
    expect(r.kind).toBe('ready');
    if (r.kind === 'ready') expect(r.statements[0]!.numberWarning).toBe(false);
  });
});

describe('matchQuotes (요약·Q&A 공용 P5 규칙)', () => {
  it('유효 인용(입력 순서)과 버린 수를 돌려준다', () => {
    const r = matchQuotes(
      ['보통주식 1,000,000주를', '없는 구절입니다 정말로', '첨부 문서의 한 문단'],
      P,
    );
    expect(r.citations.map((c) => c.paraId)).toEqual(['p00001', 'p00000']);
    expect(r.dropped).toBe(1);
  });

  it('입력 문단 순서상 처음 포함하는 문단에 대응하고 오프셋이 부분 문자열을 가리킨다', () => {
    const r = matchQuotes(['구분 | 내용'], P);
    expect(r.citations).toHaveLength(1);
    expect(r.citations[0]).toMatchObject({
      paraId: 'p00002',
      charStart: 0,
      charEnd: '구분 | 내용'.length,
    });
  });

  it('중복은 하나만 남기고 제외 수에 넣지 않는다', () => {
    const r = matchQuotes(['보통주식 1,000,000주를', '보통주식 1,000,000주를'], P);
    expect(r.citations).toHaveLength(1);
    expect(r.dropped).toBe(0);
  });

  it('빈 목록은 빈 결과', () => {
    expect(matchQuotes([], P)).toEqual({ citations: [], dropped: 0 });
  });
});
