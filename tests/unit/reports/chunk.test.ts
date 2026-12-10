// P2-M2 M2-2 (P2-4): 사업보고서 청커 — 순수·결정적 함수의 속성과 병합 규칙
// - 속성: 모든 문단이 청크에 빠짐없이 들어가고(긴 문단은 조각으로 나뉘어 이으면 원문과 같다), 청크는 한 파일의 연속된 seq 범위, chunk_no 0..n-1, 크기 불변식(≤ 2000자), 결정성
// - 병합 규칙: 제목만 있는 청크를 만들지 않는다 (I. → 1. → 본문은 한 청크, 경로 갱신). 남는 제목 전용 청크는 목차 같은 긴 제목 연속과 파일 끝뿐
// - 표 맥락, 제목 스택(수준 1~3), 경로·맥락 글자 수 상한, 임베딩 입력 문장(buildEmbedText)
import { describe, expect, it } from 'vitest';
import {
  CHUNKER_VERSION,
  CHUNK_MAX_CHARS,
  CHUNK_TARGET_CHARS,
  HEADING_PATH_ITEM_MAX,
  TABLE_CONTEXT_MAX,
  buildEmbedText,
  chunkReport,
  headingLevel,
  splitLongText,
  type ChunkInputFile,
  type ChunkInputParagraph,
  type ReportChunkDraft,
} from '@/core/reports/chunk';
import { extractedChunkInput } from '../../support/report-doc';

type Kind = 'heading' | 'para' | 'table_row';
const P = (kind: Kind, text: string): { kind: Kind; text: string } => ({ kind, text });
const H = (text: string) => P('heading', text);
const B = (text: string) => P('para', text);
const T = (text: string) => P('table_row', text);

/** 문단 목록 → 입력 파일 1개 (seq 는 0부터 연속) */
function file(
  paras: Array<{ kind: Kind; text: string }>,
  fileName = 'a.xml',
  fileSeq = 0,
): ChunkInputFile {
  return {
    fileName,
    fileSeq,
    paragraphs: paras.map((p, seq) => ({
      seq,
      paraId: `p${String(seq).padStart(5, '0')}`,
      kind: p.kind,
      text: p.text,
    })),
  };
}

/** 절 제목(수준 1~3). CHUNK_MAX_CHARS 를 넘는 문단은 제목이어도 본문으로 본다 */
const isSectionHeading = (p: ChunkInputParagraph) => {
  if (p.text.length > CHUNK_MAX_CHARS) return false;
  const l = headingLevel(p.kind, p.text);
  return l !== null && l <= 3;
};
/** 한 문자열을 n자로 맞춘다 (마침 '다.' 로 끝나 일반 문단으로 읽힌다) */
const text = (n: number, tag = '가') => `${tag.repeat(Math.max(n - 2, 1))}다.`.slice(0, n);

/**
 * P2-4 속성 + 크기 불변식 + 제목 전용 청크 규칙을 검사한다.
 * 긴 문단은 조각으로 나뉘어 여러 청크에 들어갈 수 있다: 조각 청크의 start_seq = end_seq 이고 조각을 이으면 원문과 같다
 */
function assertInvariants(files: readonly ChunkInputFile[], chunks: readonly ReportChunkDraft[]) {
  // chunk_no 는 0..n-1
  expect(chunks.map((c) => c.chunkNo)).toEqual(chunks.map((_, i) => i));
  const byFile = new Map<string, ChunkInputFile>(files.map((f) => [f.fileName, f]));
  // 문단별로 청크에 들어간 조각 (파일 → seq → 조각들, 청크 순서)
  const pieces = new Map<string, Map<number, string[]>>();
  for (const c of chunks) {
    const f = byFile.get(c.fileName);
    expect(f, `알 수 없는 파일 ${c.fileName}`).toBeDefined();
    const paras = f!.paragraphs.filter((p) => p.seq >= c.startSeq && p.seq <= c.endSeq);
    // 연속된 seq 범위 (구멍 없음)
    expect(paras.map((p) => p.seq)).toEqual(
      Array.from({ length: c.endSeq - c.startSeq + 1 }, (_, i) => c.startSeq + i),
    );
    expect(c.body.length).toBeGreaterThan(0);
    // 본문은 문단(또는 조각)을 줄바꿈으로 이은 것이다 (합성 입력의 문단에는 줄바꿈이 없다)
    const lines = c.body.split('\n');
    expect(lines).toHaveLength(paras.length);
    const perFile = pieces.get(c.fileName) ?? new Map<number, string[]>();
    pieces.set(c.fileName, perFile);
    paras.forEach((p, k) => {
      perFile.set(p.seq, [...(perFile.get(p.seq) ?? []), lines[k]!]);
      // 청크 안쪽(첫·끝이 아닌) 문단은 통째로 들어간다
      if (k > 0 && k < paras.length - 1) expect(lines[k]).toBe(p.text);
    });
    // 크기 불변식: 모든 청크 ≤ 2000자, 목표(1000) 이하이거나 절 제목이 아닌 문단(조각)이 정확히 1개
    expect(c.body.length, `청크 ${c.chunkNo} 최대 길이`).toBeLessThanOrEqual(CHUNK_MAX_CHARS);
    const nonHeading = paras.filter((p) => !isSectionHeading(p)).length;
    if (c.body.length > CHUNK_TARGET_CHARS) {
      // 예외: 목표를 넘는 절 제목(1001~2000자) 1개만 담은 청크 (제목은 본문과 합치지 않고 먼저 내보낸다)
      const lone = nonHeading === 0 && paras.length === 1;
      if (!lone) {
        expect(nonHeading, `청크 ${c.chunkNo} 가 목표를 넘는데 본문 문단이 ${nonHeading}개`).toBe(
          1,
        );
      }
    }
    // 경로·맥락 상한, 임베딩 문장 상한 (머리말 포함 2,275자)
    for (const item of c.headingPath)
      expect(item.length).toBeLessThanOrEqual(HEADING_PATH_ITEM_MAX);
    if (c.tableContext !== null) {
      expect(c.tableContext.length).toBeGreaterThan(0);
      expect(c.tableContext.length).toBeLessThanOrEqual(TABLE_CONTEXT_MAX);
    }
    expect(buildEmbedText(c).length, `청크 ${c.chunkNo} 임베딩 문장`).toBeLessThanOrEqual(
      CHUNK_MAX_CHARS + 275,
    );
  }
  // 모든 문단이 빠짐없이 들어갔고, 조각을 이으면 원문과 글자 하나 다르지 않다
  for (const f of files) {
    const perFile = pieces.get(f.fileName) ?? new Map<number, string[]>();
    expect([...perFile.keys()], f.fileName).toEqual(f.paragraphs.map((p) => p.seq));
    for (const p of f.paragraphs) {
      const got = perFile.get(p.seq)!;
      expect(got.join(''), `문단 ${p.seq} 복원`).toBe(p.text);
      // 나뉘었다면 목표보다 긴 문단이다 (조각 청크는 첫 조각 여유가 목표 이상일 때만 만든다)
      if (got.length > 1) expect(p.text.length).toBeGreaterThan(CHUNK_TARGET_CHARS);
    }
  }
  // 파일 순서가 보존된다
  const order = chunks.map((c) => c.fileName).filter((n, i, a) => i === 0 || a[i - 1] !== n);
  expect(order).toEqual(files.filter((f) => f.paragraphs.length > 0).map((f) => f.fileName));

  // 조각 청크(같은 문단 seq 에서 이어지는 청크) 뒤에는 다른 문단을 붙이지 않는다
  chunks.forEach((c, i) => {
    const next = chunks[i + 1];
    if (!next || next.fileName !== c.fileName) return;
    if (next.startSeq === c.endSeq) {
      // 다음 청크가 이 청크의 끝 문단에서 이어진다 = 그 문단은 조각이고, 이 청크는 그 조각으로 끝난다
      expect(next.startSeq).toBe(c.endSeq);
    } else {
      expect(next.startSeq).toBe(c.endSeq + 1);
    }
  });

  // 제목만 있는 청크: 파일 끝이거나, (a) 다음 청크가 같은 파일의 절 제목으로 시작하는데 합치면 목표를 넘거나
  // (b) 제목 자체가 목표 이상이라 본문과 합치지 않고 먼저 내보낸 경우뿐이다
  chunks.forEach((c, i) => {
    const f = byFile.get(c.fileName)!;
    const paras = f.paragraphs.filter((p) => p.seq >= c.startSeq && p.seq <= c.endSeq);
    if (!paras.every(isSectionHeading)) return;
    const next = chunks[i + 1];
    if (!next || next.fileName !== c.fileName) return; // 파일 끝의 제목
    if (c.body.length >= CHUNK_TARGET_CHARS) return; // (b)
    const nextFirst = f.paragraphs.find((p) => p.seq === next.startSeq)!;
    expect(isSectionHeading(nextFirst), `제목 전용 청크 ${c.chunkNo} 뒤가 본문으로 시작`).toBe(
      true,
    );
    expect(c.body.length + 1 + nextFirst.text.length).toBeGreaterThan(CHUNK_TARGET_CHARS);
  });
}

describe('상수', () => {
  it('CHUNKER_VERSION 1, 목표 1000자, 최대 2000자, 경로 항목 60자, 표 맥락 80자', () => {
    expect(CHUNKER_VERSION).toBe(1);
    expect(CHUNK_TARGET_CHARS).toBe(1000);
    expect(CHUNK_MAX_CHARS).toBe(2000);
    expect(HEADING_PATH_ITEM_MAX).toBe(60);
    expect(TABLE_CONTEXT_MAX).toBe(80);
  });
});

describe('headingLevel', () => {
  it.each([
    ['heading', 'I. 회사의 개요', 1],
    ['heading', 'IV. 이사의 경영진단 및 분석의견', 1],
    ['heading', 'Ⅱ. 사업의 내용', 1],
    ['heading', '1. 회사의 개요', 2],
    ['heading', '가. 회사의 연혁', 3],
    ['heading', '(1) 세부 항목', 4],
    ['heading', '2) 세부 항목', 4],
    ['heading', '패턴 없는 제목', 2], // 추출기가 heading 으로 표시했으면 패턴이 없어도 수준 2
    ['para', '2. 사업의 내용', 2],
    ['para', '가. 총괄 현황', 3],
  ] as const)('%s %j → 수준 %i', (kind, t, level) => {
    expect(headingLevel(kind, t)).toBe(level);
  });

  it.each([
    ['table_row', 'I. 표 행은 제목이 아니다'],
    ['para', '1. 회사는 매출이 증가했다.'], // 문장 종결(다.)
    ['para', '1. 사업의 개요'], // 종결 '요' 로 끝나 문장으로 본다
    ['para', `1. ${'긴'.repeat(70)}`], // 60자 초과
    ['para', '일반 문단입니다'],
    ['para', '1.5배 증가'], // 소수는 제목이 아니다
  ] as const)('%s %j → 제목 아님', (kind, t) => {
    expect(headingLevel(kind, t)).toBeNull();
  });
});

describe('기본 동작', () => {
  it('입력이 없거나 문단이 없으면 청크가 없다', () => {
    expect(chunkReport([])).toEqual([]);
    expect(chunkReport([file([])])).toEqual([]);
  });

  it('문단 1개 → 청크 1개 (경로 비어 있음, 맥락 null)', () => {
    expect(chunkReport([file([B('짧은 본문입니다.')])])).toEqual([
      {
        chunkNo: 0,
        fileName: 'a.xml',
        startSeq: 0,
        endSeq: 0,
        headingPath: [],
        tableContext: null,
        body: '짧은 본문입니다.',
      },
    ]);
  });

  it('본문은 문단을 줄바꿈으로 잇는다', () => {
    const [c] = chunkReport([file([B('첫째 문단이다.'), B('둘째 문단이다.')])]);
    expect(c!.body).toBe('첫째 문단이다.\n둘째 문단이다.');
    expect([c!.startSeq, c!.endSeq]).toEqual([0, 1]);
  });

  it('목표 글자 수(1000)를 넘기 직전에 새 청크로 나눈다', () => {
    // 문단 100자 × 30: 9개(100*9 + 구분 8 = 908) + 다음 1개(1009) > 1000 → 9개씩
    const files = [file(Array.from({ length: 30 }, () => B(text(100))))];
    const chunks = chunkReport(files);
    assertInvariants(files, chunks);
    expect(chunks.map((c) => c.endSeq - c.startSeq + 1)).toEqual([9, 9, 9, 3]);
    expect(Math.max(...chunks.map((c) => c.body.length))).toBeLessThanOrEqual(CHUNK_TARGET_CHARS);
  });

  it('정확히 목표 글자 수인 경계: 합이 1000 이면 같은 청크, 1001 이면 나뉜다', () => {
    const fit = [file([B(text(500)), B(text(499))])]; // 500 + 1 + 499 = 1000
    expect(chunkReport(fit)).toHaveLength(1);
    const over = [file([B(text(500)), B(text(500))])]; // 1001
    expect(chunkReport(over)).toHaveLength(2);
  });

  it('목표(1000)는 넘지만 최대(2000) 이하인 문단 1개는 나누지 않고 한 청크가 된다', () => {
    const files = [file([B(text(1500)), B(text(50))])];
    const chunks = chunkReport(files);
    assertInvariants(files, chunks);
    expect(chunks.map((c) => [c.startSeq, c.endSeq, c.body.length])).toEqual([
      [0, 0, 1500],
      [1, 1, 50], // 큰 청크에는 더 붙지 않는다
    ]);
  });
});

describe('제목 경로와 병합 규칙 (M2-2)', () => {
  it('I. 회사의 개요 / 1. 회사의 개요 / 본문 → 한 청크이고 경로는 두 제목이다 (제목만 있는 청크 없음)', () => {
    const files = [file([H('I. 회사의 개요'), H('1. 회사의 개요'), B(text(300))])];
    const chunks = chunkReport(files);
    assertInvariants(files, chunks);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({
      startSeq: 0,
      endSeq: 2,
      headingPath: ['I. 회사의 개요', '1. 회사의 개요'],
    });
    expect(chunks[0]!.body.split('\n')[0]).toBe('I. 회사의 개요');
  });

  it('제목 3단 연속(I. → 1. → 가.) 도 본문과 한 청크이고 경로가 마지막 제목까지 갱신된다', () => {
    const [c, ...rest] = chunkReport([
      file([H('I. 회사의 개요'), H('1. 회사의 개요'), H('가. 회사의 연혁'), B(text(100))]),
    ]);
    expect(rest).toEqual([]);
    expect(c!.headingPath).toEqual(['I. 회사의 개요', '1. 회사의 개요', '가. 회사의 연혁']);
  });

  it('본문이 있는 버퍼 뒤의 절 제목은 새 청크를 시작하고 경로는 새 제목을 포함한다', () => {
    const files = [file([H('I. 개요'), B(text(100)), H('II. 사업'), B(text(100))])];
    const chunks = chunkReport(files);
    assertInvariants(files, chunks);
    expect(chunks.map((c) => [c.startSeq, c.endSeq, c.headingPath])).toEqual([
      [0, 1, ['I. 개요']],
      [2, 3, ['II. 사업']],
    ]);
  });

  it('제목 스택: 같거나 낮은 수준 제목이 오면 그 수준 이상을 걷어낸다', () => {
    const files = [
      file([
        H('I. 개요'),
        B(text(100)),
        H('1. 일반'),
        B(text(100)),
        H('가. 세부'),
        B(text(100)),
        H('2. 두번째'), // 가.(3) 과 1.(2) 을 걷어낸다 → [I, 2]
        B(text(100)),
        H('II. 다음'), // 전부 걷어낸다 → [II]
        B(text(100)),
      ]),
    ];
    const chunks = chunkReport(files);
    assertInvariants(files, chunks);
    expect(chunks.map((c) => c.headingPath)).toEqual([
      ['I. 개요'],
      ['I. 개요', '1. 일반'],
      ['I. 개요', '1. 일반', '가. 세부'],
      ['I. 개요', '2. 두번째'],
      ['II. 다음'],
    ]);
  });

  it('수준 4(괄호 번호) 제목은 절 제목이 아니라 본문 취급이다 (새 청크를 시작하지 않고 경로에 안 들어간다)', () => {
    const [c, ...rest] = chunkReport([
      file([H('1. 일반'), B(text(100)), H('(1) 세부 항목'), B(text(100))]),
    ]);
    expect(rest).toEqual([]);
    expect(c!.headingPath).toEqual(['1. 일반']);
    expect(c!.body).toContain('(1) 세부 항목');
  });

  it('경로 항목은 60자로 자른다', () => {
    const long = `I. ${'가'.repeat(100)}`;
    const [c] = chunkReport([file([H(long), B(text(50))])]);
    expect(c!.headingPath).toEqual([long.slice(0, HEADING_PATH_ITEM_MAX)]);
    expect(c!.headingPath[0]).toHaveLength(60);
    expect(c!.body.startsWith(long)).toBe(true); // 본문에는 제목 전문이 남는다
  });

  it('제목 뒤 본문이 목표보다 크고 최대 안에 들어가면 제목과 같은 청크에 들어간다 (제목만 있는 청크 방지)', () => {
    const files = [file([H('1. 일반'), B(text(1800))])];
    const chunks = chunkReport(files);
    assertInvariants(files, chunks);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.endSeq).toBe(1);
    expect(chunks[0]!.body.length).toBe('1. 일반'.length + 1 + 1800);
    expect(chunks[0]!.body.length).toBeGreaterThan(CHUNK_TARGET_CHARS);
  });

  it('제목 뒤 본문이 제목과 합쳐 최대(2000)를 넘으면 본문을 나눠 첫 조각만 제목과 합친다', () => {
    const files = [file([H('1. 일반'), B(text(3000))])];
    const chunks = chunkReport(files);
    assertInvariants(files, chunks);
    expect(chunks.map((c) => [c.startSeq, c.endSeq])).toEqual([
      [0, 1], // 제목 + 첫 조각
      [1, 1], // 나머지 조각
    ]);
    expect(chunks[0]!.body.startsWith('1. 일반\n')).toBe(true);
    expect(chunks[0]!.body.length).toBeLessThanOrEqual(CHUNK_MAX_CHARS);
    expect(chunks[1]!.headingPath).toEqual(['1. 일반']);
  });

  it('큰 본문 문단 뒤의 다음 본문은 새 청크다 (큰 청크에 더 붙지 않는다)', () => {
    const files = [file([H('1. 일반'), B(text(1800)), B(text(50))])];
    const chunks = chunkReport(files);
    assertInvariants(files, chunks);
    expect(chunks.map((c) => [c.startSeq, c.endSeq])).toEqual([
      [0, 1],
      [2, 2],
    ]);
    // 두 번째 청크의 경로도 같은 제목이다
    expect(chunks[1]!.headingPath).toEqual(['1. 일반']);
  });

  it('목차처럼 합치면 목표를 넘는 제목 연속은 제목만 있는 청크로 나뉜다 (허용된 예외)', () => {
    const toc = Array.from({ length: 80 }, (_, i) => H(`${(i % 9) + 1}. ${'목차항목'.repeat(5)}`));
    const files = [file([...toc, B(text(200))])];
    const chunks = chunkReport(files);
    assertInvariants(files, chunks);
    const headingOnly = chunks.filter((c) => {
      const f = files[0]!;
      return f.paragraphs
        .filter((p) => p.seq >= c.startSeq && p.seq <= c.endSeq)
        .every(isSectionHeading);
    });
    expect(headingOnly.length).toBeGreaterThanOrEqual(1);
    // 제목 전용 청크도 목표 이하이다 (합칠 수 있는 만큼만 합친다)
    for (const c of headingOnly) expect(c.body.length).toBeLessThanOrEqual(CHUNK_TARGET_CHARS);
    // 마지막 청크는 본문을 포함한다
    expect(chunks.at(-1)!.body).toContain(text(200));
  });

  it('두 제목의 합이 목표를 넘으면 앞 제목은 제목만 있는 청크가 된다 (이어지는 제목이 병합되지 않는 경계)', () => {
    const h1 = `I. ${'가'.repeat(600)}`;
    const h2 = `1. ${'나'.repeat(600)}`;
    const files = [file([H(h1), H(h2), B(text(50))])];
    const chunks = chunkReport(files);
    assertInvariants(files, chunks);
    expect(chunks.map((c) => [c.startSeq, c.endSeq])).toEqual([
      [0, 0],
      [1, 2],
    ]);
  });

  it('파일 끝의 제목은 제목만 있는 청크로 남는다 (허용된 예외)', () => {
    const files = [file([B(text(100)), H('II. 끝 제목')])];
    const chunks = chunkReport(files);
    assertInvariants(files, chunks);
    expect(chunks.map((c) => [c.startSeq, c.endSeq])).toEqual([
      [0, 0],
      [1, 1],
    ]);
    expect(chunks[1]!.headingPath).toEqual(['II. 끝 제목']);
  });

  it('본문 문단으로 읽히는 번호 문단(문장 종결)은 제목이 아니다', () => {
    const [c, ...rest] = chunkReport([file([B('1. 회사는 매출이 증가했다.'), B(text(50))])]);
    expect(rest).toEqual([]);
    expect(c!.headingPath).toEqual([]);
  });
});

describe('표 맥락', () => {
  it('표 행으로 시작하는 청크는 바로 앞 일반 문단(최대 80자)을 맥락으로 갖는다', () => {
    const lead = `다음은 사업부문별 매출 현황이다. ${'가'.repeat(900)}`;
    const files = [file([B(lead), T(text(200, '표')), T(text(200, '행'))])];
    const chunks = chunkReport(files);
    assertInvariants(files, chunks);
    // lead(~918자) + 표 행 200자 > 1000 → 표 행이 새 청크를 시작한다
    expect(chunks).toHaveLength(2);
    expect(chunks[1]!.tableContext).toBe(lead.slice(0, TABLE_CONTEXT_MAX));
    expect(chunks[1]!.tableContext).toHaveLength(80);
    expect(chunks[0]!.tableContext).toBeNull();
  });

  it('맥락은 직전 "일반 문단"이다: 표 행은 맥락 후보가 아니다', () => {
    const files = [file([B('표 설명 문단이다.'), T(text(900, '나')), T(text(900, '다'))])];
    const chunks = chunkReport(files);
    assertInvariants(files, chunks);
    expect(chunks).toHaveLength(2);
    expect(chunks[1]!.tableContext).toBe('표 설명 문단이다.');
  });

  it('제목으로 시작하는 청크는 표가 이어져도 맥락이 null 이다', () => {
    const [c] = chunkReport([file([B('앞 문단이다.'), H('1. 표 절'), T('a | b'), T('c | d')])]);
    // 앞 문단은 본문이 있는 버퍼라 제목이 새 청크를 시작한다
    const chunks = chunkReport([file([B('앞 문단이다.'), H('1. 표 절'), T('a | b'), T('c | d')])]);
    expect(c).toBeDefined();
    expect(chunks).toHaveLength(2);
    expect(chunks[1]!.tableContext).toBeNull();
    expect(chunks[1]!.body).toBe('1. 표 절\na | b\nc | d');
  });

  it('파일의 첫 문단이 표 행이면 맥락이 없고, 이전 파일의 문단은 맥락이 되지 않는다', () => {
    const files = [
      file([B('첫 파일 본문이다.')], 'a.xml', 0),
      file([T('a | b'), B('둘째 파일 본문이다.')], 'b.xml', 1),
    ];
    const chunks = chunkReport(files);
    assertInvariants(files, chunks);
    expect(chunks).toHaveLength(2);
    expect(chunks[1]).toMatchObject({ fileName: 'b.xml', tableContext: null });
  });
});

describe('여러 파일', () => {
  it('청크는 파일 경계를 넘지 않고 chunk_no 는 보고서 전체에서 0부터 이어지며 제목 스택은 파일마다 초기화된다', () => {
    const files = [
      file([H('I. 첫 파일'), B(text(100))], 'a.xml', 0),
      file([B(text(100)), H('1. 둘째 파일 절'), B(text(100))], 'b.xml', 1),
    ];
    const chunks = chunkReport(files);
    assertInvariants(files, chunks);
    expect(chunks.map((c) => [c.chunkNo, c.fileName, c.headingPath])).toEqual([
      [0, 'a.xml', ['I. 첫 파일']],
      [1, 'b.xml', []], // 첫 파일의 제목이 이어지지 않는다
      [2, 'b.xml', ['1. 둘째 파일 절']],
    ]);
  });

  it('seq 범위는 파일마다 따로다 (둘째 파일의 청크는 seq 0 에서 시작)', () => {
    const files = [
      file([B(text(100)), B(text(100))], 'a.xml', 0),
      file([B(text(100)), B(text(100))], 'b.xml', 1),
    ];
    const chunks = chunkReport(files);
    expect(chunks.map((c) => [c.fileName, c.startSeq, c.endSeq])).toEqual([
      ['a.xml', 0, 1],
      ['b.xml', 0, 1],
    ]);
  });

  it('문단이 없는 파일은 건너뛴다', () => {
    const chunks = chunkReport([file([], 'a.xml', 0), file([B(text(50))], 'b.xml', 1)]);
    expect(chunks.map((c) => [c.chunkNo, c.fileName])).toEqual([[0, 'b.xml']]);
  });
});

describe('splitLongText: 긴 문단을 조각으로 나눈다', () => {
  it('한도 이하이면 나누지 않고, 빈 문자열은 조각이 없다', () => {
    expect(splitLongText('짧은 문단이다.')).toEqual(['짧은 문단이다.']);
    expect(splitLongText('가'.repeat(2000))).toEqual(['가'.repeat(2000)]);
    expect(splitLongText('')).toEqual([]);
  });

  it('문장 경계(". " 뒤)를 우선해 한도 안에서 가장 늦은 경계에서 자른다', () => {
    const s1 = `${'가'.repeat(900)}다. `;
    const s2 = `${'나'.repeat(900)}다. `;
    const s3 = `${'다'.repeat(900)}다.`;
    const text = s1 + s2 + s3; // 경계는 903, 1806 (1000 초과·2000 이하인 마지막 경계 = 1806)
    const out = splitLongText(text);
    expect(out).toEqual([s1 + s2, s3]);
    expect(out.join('')).toBe(text);
  });

  it('줄바꿈도 문장 경계다', () => {
    const text = `${'가'.repeat(1200)}\n${'나'.repeat(1500)}`;
    const out = splitLongText(text);
    expect(out[0]).toBe(`${'가'.repeat(1200)}\n`);
    expect(out.join('')).toBe(text);
  });

  it('문장 경계가 없으면 공백 경계에서 자른다', () => {
    const text = Array.from({ length: 700 }, (_, i) => `단어${i}`).join(' ');
    const out = splitLongText(text);
    expect(out.length).toBeGreaterThan(1);
    for (const piece of out.slice(0, -1)) {
      expect(piece.endsWith(' ')).toBe(true);
      expect(piece.length).toBeGreaterThan(1000); // 한도의 절반을 넘는 경계만 쓴다
      expect(piece.length).toBeLessThanOrEqual(2000);
    }
    expect(out.join('')).toBe(text);
  });

  it('경계가 한도의 절반 이하에만 있으면 쓰지 않고 한도 위치에서 자른다', () => {
    const text = `${'가'.repeat(99)}다. ${'나'.repeat(3000)}`; // 경계는 102 뿐
    const out = splitLongText(text);
    expect(out[0]).toHaveLength(2000);
    expect(out.join('')).toBe(text);
  });

  it('경계가 전혀 없으면 한도 위치에서 자른다 (2000자씩)', () => {
    const out = splitLongText('가'.repeat(4500));
    expect(out.map((o) => o.length)).toEqual([2000, 2000, 500]);
  });

  it('첫 조각 한도(firstMax)를 따르되 2000 을 넘지 않고, 이후 조각은 2000 이하다', () => {
    const text = '가'.repeat(5000);
    expect(splitLongText(text, 1200).map((o) => o.length)).toEqual([1200, 2000, 1800]);
    expect(splitLongText(text, 5000).map((o) => o.length)).toEqual([2000, 2000, 1000]);
  });

  it('서로게이트 쌍(이모지) 가운데를 자르지 않는다', () => {
    const text = `a${'😀'.repeat(1500)}`; // 2000 번째 글자 앞이 high surrogate
    const out = splitLongText(text);
    expect(out.join('')).toBe(text);
    for (const piece of out) {
      expect(piece).not.toMatch(/[\uD800-\uDBFF]$/);
      expect(piece).not.toMatch(/^[\uDC00-\uDFFF]/);
      expect(piece.length).toBeLessThanOrEqual(2000);
    }
    expect(out[0]).toHaveLength(1999);
  });

  it('무작위 문자열(공백·문장 부호·줄바꿈·이모지 혼합)에서 항상 손실 없이 이어지고 비어 있는 조각이 없으며 한도 이하다', () => {
    let a = 12345;
    const rand = () => {
      a = (Math.imul(a, 1664525) + 1013904223) >>> 0;
      return a / 4294967296;
    };
    const alphabet = ['가', '나', '다', ' ', ' ', '. ', '? ', '\n', '😀', 'x', '。'];
    for (let n = 0; n < 60; n++) {
      const len = 1 + Math.floor(rand() * 9000);
      let text = '';
      while (text.length < len) text += alphabet[Math.floor(rand() * alphabet.length)];
      const firstMax = 1 + Math.floor(rand() * 2500);
      const out = splitLongText(text, firstMax);
      expect(out.join('')).toBe(text);
      out.forEach((piece, i) => {
        expect(piece.length).toBeGreaterThan(0);
        expect(piece.length).toBeLessThanOrEqual(i === 0 ? Math.min(firstMax, 2000) : 2000);
      });
    }
  });

  it('결정적이다 (같은 입력 → 같은 조각)', () => {
    const text = `${'가'.repeat(900)}다. ${'나'.repeat(2500)}`;
    expect(splitLongText(text)).toEqual(splitLongText(text));
  });
});

describe('긴 문단은 조각 청크로 나뉜다 (임베딩 모델 입력 한도, CHUNK_MAX_CHARS)', () => {
  it('정확히 2000자는 한 청크, 2001자는 두 조각 청크다 (경계)', () => {
    const one = [file([B(text(2000))])];
    expect(chunkReport(one)).toHaveLength(1);
    const files = [file([B(text(2001))])];
    const chunks = chunkReport(files);
    assertInvariants(files, chunks);
    expect(chunks.map((c) => [c.startSeq, c.endSeq, c.body.length])).toEqual([
      [0, 0, 2000],
      [0, 0, 1],
    ]);
  });

  it('조각 청크는 start_seq = end_seq 이고 이으면 원문과 같으며 앞뒤 문단은 조각 청크에 붙지 않는다', () => {
    const long = text(4500);
    const files = [file([B(text(1500)), B(long), B(text(50))])];
    const chunks = chunkReport(files);
    assertInvariants(files, chunks);
    expect(chunks.map((c) => [c.startSeq, c.endSeq])).toEqual([
      [0, 0],
      [1, 1],
      [1, 1],
      [1, 1],
      [2, 2],
    ]);
    expect(
      chunks
        .filter((c) => c.startSeq === 1)
        .map((c) => c.body)
        .join(''),
    ).toBe(long);
    expect(chunks.map((c) => c.chunkNo)).toEqual([0, 1, 2, 3, 4]);
  });

  it('조각은 문장 경계를 우선한다 (실제 문장 문단)', () => {
    const sentence = (n: number) => `${n}번째 문장은 합성된 내용을 길게 서술하는 문장입니다. `;
    const long = Array.from({ length: 150 }, (_, i) => sentence(i))
      .join('')
      .trimEnd();
    expect(long.length).toBeGreaterThan(4000);
    const files = [file([B(long)])];
    const chunks = chunkReport(files);
    assertInvariants(files, chunks);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    for (const c of chunks.slice(0, -1)) expect(c.body).toMatch(/입니다\. $/);
  });

  it('제목 + 긴 본문: 첫 조각만 제목과 합치고, 모든 조각이 같은 제목 경로를 가진다', () => {
    const files = [file([H('I. 개요'), H('1. 일반'), B(text(5000))])];
    const chunks = chunkReport(files);
    assertInvariants(files, chunks);
    expect(chunks[0]).toMatchObject({ startSeq: 0, endSeq: 2 });
    expect(chunks[0]!.body.startsWith('I. 개요\n1. 일반\n')).toBe(true);
    for (const c of chunks) expect(c.headingPath).toEqual(['I. 개요', '1. 일반']);
    for (const c of chunks.slice(1)) expect([c.startSeq, c.endSeq]).toEqual([2, 2]);
  });

  it('긴 표 행도 조각으로 나뉘고 모든 조각이 같은 표 맥락(직전 일반 문단)을 가진다', () => {
    const lead = `표 설명 문단이다. ${'가'.repeat(100)}다.`;
    const files = [file([B(lead), T(text(4500, '표'))])];
    const chunks = chunkReport(files);
    assertInvariants(files, chunks);
    const frags = chunks.filter((c) => c.startSeq === 1);
    expect(frags.length).toBeGreaterThanOrEqual(3);
    for (const c of frags) expect(c.tableContext).toBe(lead.slice(0, TABLE_CONTEXT_MAX));
  });

  it('최대(2000)를 넘는 "제목"은 절 제목이 아니라 본문이다 (경로에 들어가지 않고 조각으로 나뉜다)', () => {
    const files = [file([H('1. 일반'), H(`I. ${'가'.repeat(2500)}`), B(text(100))])];
    const chunks = chunkReport(files);
    assertInvariants(files, chunks);
    for (const c of chunks) expect(c.headingPath).toEqual(['1. 일반']);
    expect(chunks.some((c) => c.headingPath.some((h) => h.startsWith('I. ')))).toBe(false);
    expect(chunks.some((c) => c.body.length > 0 && c.endSeq === 1)).toBe(true);
  });

  it('제목이 목표(1000) 이상이면 본문과 합치지 않고 제목을 먼저 내보낸다 (경계: 999자는 합치고 1000자는 따로)', () => {
    const merged = [file([H(`1. ${'가'.repeat(996)}`), B(text(100))])]; // 제목 999자
    expect(merged[0]!.paragraphs[0]!.text).toHaveLength(999);
    const m = chunkReport(merged);
    assertInvariants(merged, m);
    expect(m).toHaveLength(1);

    const split = [file([H(`1. ${'가'.repeat(997)}`), B(text(100))])]; // 제목 1000자
    expect(split[0]!.paragraphs[0]!.text).toHaveLength(1000);
    const sp = chunkReport(split);
    assertInvariants(split, sp);
    expect(sp.map((c) => [c.startSeq, c.endSeq])).toEqual([
      [0, 0],
      [1, 1],
    ]);
    expect(sp[1]!.headingPath).toEqual([
      split[0]!.paragraphs[0]!.text.slice(0, HEADING_PATH_ITEM_MAX),
    ]);
  });

  it('긴 제목(1500자) 뒤의 긴 본문도 제목 청크가 먼저, 본문 조각이 이어진다', () => {
    const files = [file([H(`I. ${'가'.repeat(1500)}`), B(text(3000))])];
    const chunks = chunkReport(files);
    assertInvariants(files, chunks);
    expect(chunks[0]).toMatchObject({ startSeq: 0, endSeq: 0 });
    expect(chunks.slice(1).every((c) => c.startSeq === 1 && c.endSeq === 1)).toBe(true);
  });

  it('임베딩 문장은 머리말을 붙여도 최대 2,275자를 넘지 않는다 (경로 3×60자 + 표 맥락 80자 + 본문 2000자: 정확히 한계)', () => {
    const h = (tag: string) => `${tag} ${'제'.repeat(70)}`;
    const files = [
      file([
        H(h('I.')),
        H(h('1.')),
        H(h('가.')),
        B(text(100)), // 표 맥락이 될 일반 문단
        T(text(2000, '표')),
      ]),
    ];
    const chunks = chunkReport(files);
    assertInvariants(files, chunks);
    const table = chunks.find((c) => c.tableContext !== null)!;
    expect(table.headingPath).toHaveLength(3);
    expect(table.headingPath.every((x) => x.length === 60)).toBe(true);
    expect(table.tableContext).toHaveLength(TABLE_CONTEXT_MAX);
    expect(table.body).toHaveLength(2000);
    expect(buildEmbedText(table)).toHaveLength(2275);
  });
});

describe('결정성', () => {
  const sample = [
    file([
      H('I. 회사의 개요'),
      H('1. 회사의 개요'),
      B(text(400)),
      B(text(700)),
      T('항목 | 값'),
      T('매출 | 100'),
      H('II. 사업의 내용'),
      B(text(2500)),
      B(text(30)),
    ]),
  ];

  it('같은 입력이면 항상 같은 출력이다 (두 번 실행해 깊은 비교)', () => {
    expect(chunkReport(sample)).toEqual(chunkReport(sample));
    expect(JSON.stringify(chunkReport(sample))).toBe(JSON.stringify(chunkReport(sample)));
  });

  it('입력을 바꾸지 않는다 (깊게 얼린 입력에서도 동작한다)', () => {
    const frozen = structuredClone(sample);
    for (const f of frozen) {
      for (const p of f.paragraphs) Object.freeze(p);
      Object.freeze(f.paragraphs);
      Object.freeze(f);
    }
    expect(() => chunkReport(frozen)).not.toThrow();
    expect(frozen).toEqual(sample);
  });

  it('반환한 청크가 입력과 객체를 공유하지 않는다 (경로 배열을 바꿔도 다음 호출에 영향 없음)', () => {
    const a = chunkReport(sample);
    a[0]!.headingPath.push('오염');
    const b = chunkReport(sample);
    expect(b[0]!.headingPath).not.toContain('오염');
  });
});

describe('속성 검사: 무작위 합성 입력 (고정 시드)', () => {
  /** mulberry32 — 시드가 같으면 같은 수열 */
  function rng(seed: number) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function randomFile(rand: () => number, fileName: string, fileSeq: number): ChunkInputFile {
    const n = Math.floor(rand() * 120);
    const paras: Array<{ kind: Kind; text: string }> = [];
    let hn = 0;
    for (let i = 0; i < n; i++) {
      const r = rand();
      if (r < 0.12) {
        const lvl = Math.floor(rand() * 4);
        const tag = ['I.', `${(hn % 9) + 1}.`, '가.', `(${(hn % 9) + 1})`][lvl]!;
        hn += 1;
        const len = 5 + Math.floor(rand() * (rand() < 0.1 ? 700 : 60));
        paras.push(H(`${tag} ${'제'.repeat(len)}`));
      } else if (r < 0.3) {
        paras.push(T(text(5 + Math.floor(rand() * 400), '표')));
      } else {
        const len = 5 + Math.floor(rand() * (rand() < 0.08 ? 4000 : 500));
        paras.push(B(text(len)));
      }
    }
    return file(paras, fileName, fileSeq);
  }

  it.each([1, 2, 3, 7, 42, 99, 1234, 20260310])(
    '시드 %i: 속성(P2-4)이 모두 성립하고 두 번 실행이 같다',
    (seed) => {
      const rand = rng(seed);
      const files = [
        randomFile(rand, 'a.xml', 0),
        randomFile(rand, 'b.xml', 1),
        randomFile(rand, 'c.xml', 2),
      ];
      const chunks = chunkReport(files);
      assertInvariants(files, chunks);
      expect(chunkReport(files)).toEqual(chunks);
    },
  );

  it('여러 시드(200개)에서도 성립한다', () => {
    for (let seed = 1000; seed < 1200; seed++) {
      const rand = rng(seed);
      const files = [randomFile(rand, 'a.xml', 0), randomFile(rand, 'b.xml', 1)];
      assertInvariants(files, chunkReport(files));
    }
  });
});

describe('추출기 출력과 함께 (합성 보고서 골든)', () => {
  const files = extractedChunkInput({
    '20260310000001.xml': {
      parts: 3,
      sectionsPerPart: 3,
      parasPerSection: 6,
      paraChars: 260,
      tableRows: 4,
    },
    '20260310000001_00760.xml': {
      parts: 1,
      sectionsPerPart: 2,
      parasPerSection: 3,
      paraChars: 120,
      prefix: '첨부',
    },
  });

  it('추출 결과는 파일 2개, 문단이 충분하다', () => {
    expect(files).toHaveLength(2);
    expect(files[0]!.paragraphs.some((p) => p.kind === 'heading')).toBe(true);
    expect(files[0]!.paragraphs.some((p) => p.kind === 'table_row')).toBe(true);
    expect(files.reduce((n, f) => n + f.paragraphs.length, 0)).toBeGreaterThan(100);
  });

  it('속성이 성립하고 제목만 있는 청크가 없으며(목차 없음) 모든 청크가 목표 이하다', () => {
    const chunks = chunkReport(files);
    assertInvariants(files, chunks);
    for (const c of chunks) {
      expect(c.body.length, `청크 ${c.chunkNo}`).toBeLessThanOrEqual(CHUNK_TARGET_CHARS);
      const f = files.find((x) => x.fileName === c.fileName)!;
      const paras = f.paragraphs.filter((p) => p.seq >= c.startSeq && p.seq <= c.endSeq);
      expect(paras.every(isSectionHeading), `청크 ${c.chunkNo} 가 제목만 있음`).toBe(false);
    }
  });

  it('대분류·절 제목이 연속으로 나오는 곳(I. → 1.)이 한 청크로 합쳐지고 경로는 두 단계다', () => {
    const chunks = chunkReport(files);
    const first = chunks[0]!;
    expect(first.headingPath).toHaveLength(2);
    expect(first.headingPath[0]).toMatch(/^I\. /);
    expect(first.headingPath[1]).toMatch(/^1\. /);
    expect(
      first.body
        .split('\n')
        .slice(0, 2)
        .every((l) => /^(I|1)\. /.test(l)),
    ).toBe(true);
  });

  it('표 행으로 시작하는 청크는 맥락(직전 일반 문단 80자 이내)을 갖는다', () => {
    const chunks = chunkReport(files);
    const startsWithTable = chunks.filter((c) => {
      const f = files.find((x) => x.fileName === c.fileName)!;
      return f.paragraphs.find((p) => p.seq === c.startSeq)!.kind === 'table_row';
    });
    for (const c of startsWithTable) {
      // 첫 문단 앞에 일반 문단이 하나라도 있으면 맥락이 있다
      if (c.startSeq > 0) expect(c.tableContext, `청크 ${c.chunkNo}`).not.toBeNull();
    }
  });

  it('실행마다 같다 (청크 해시)', () => {
    expect(JSON.stringify(chunkReport(files))).toBe(JSON.stringify(chunkReport(files)));
  });
});

describe('buildEmbedText', () => {
  it('경로·표 맥락·본문을 "[a > b]\\n(표: ctx)\\n본문" 으로 잇는다', () => {
    expect(
      buildEmbedText({
        headingPath: ['I. 회사의 개요', '1. 회사의 개요'],
        tableContext: '매출 현황',
        body: '본문 줄1\n본문 줄2',
      }),
    ).toBe('[I. 회사의 개요 > 1. 회사의 개요]\n(표: 매출 현황)\n본문 줄1\n본문 줄2');
  });

  it('경로만 있으면 경로 + 본문', () => {
    expect(buildEmbedText({ headingPath: ['I. 개요'], tableContext: null, body: '본문' })).toBe(
      '[I. 개요]\n본문',
    );
  });

  it('맥락만 있으면 맥락 + 본문', () => {
    expect(buildEmbedText({ headingPath: [], tableContext: '표 설명', body: '본문' })).toBe(
      '(표: 표 설명)\n본문',
    );
  });

  it('빈 부분은 생략되어 본문만 남는다 (빈 맥락 문자열도 생략)', () => {
    expect(buildEmbedText({ headingPath: [], tableContext: null, body: '본문' })).toBe('본문');
    expect(buildEmbedText({ headingPath: [], tableContext: '', body: '본문' })).toBe('본문');
  });

  it('결정적이다: 같은 청크는 같은 문장을 만든다 (저장 없이 다시 만들 수 있다)', () => {
    const c = { headingPath: ['II. 사업'], tableContext: '맥락', body: '내용' };
    expect(buildEmbedText(c)).toBe(buildEmbedText({ ...c }));
  });
});
