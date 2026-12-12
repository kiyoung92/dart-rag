// P2-M3 M3-4 (P2-12): Q&A 검색 — 보고서 1건 범위(현재·ready 조인), 벡터 정확 검색, pg_trgm 키워드 다리, RRF 결합,
// 문단 해석(PK 조회), 예산 채우기(너무 큰 발췌 건너뜀·최대 12개·12,000자), 조각 청크의 문단 1회 포함.
// 실제 임베딩 서버 없이 결정적 가짜 벡터(fakeVector)를 쓴다.
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  QA_CANDIDATES_PER_LEG,
  QA_CONTEXT_MAX_CHARS,
  QA_RESOLVE_CANDIDATES,
  QA_TOP_K,
  buildExcerpts,
  contextBudget,
  keywordLeg,
  retrieveContext,
  vectorLeg,
} from '@/core/qa/retrieve';
import {
  DOCUMENT_WRAPPER_CHARS,
  buildQaInput,
  buildQuestionBlock,
  excerptBlockChars,
} from '@/core/qa/prompt';
import { extractKeywords } from '@/core/qa/keywords';
import { report } from '@/db/schema/reports';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { REPORT_START, fakeVector, seedQaReport, type QaChunkSpec } from '../../support/qa';

const { db, close } = createTestDb({ max: 5 });
const clock = createFakeClock(REPORT_START);

beforeEach(async () => {
  clock.set(REPORT_START);
  await truncateAll(db);
});
afterAll(async () => close());

/** 문단 n 개짜리 단일 파일 */
const para = (text: string, kind: 'heading' | 'para' | 'table_row' = 'para') => ({ text, kind });
const MODEL = 'bge-m3';

async function retrieve(
  seeded: { reportId: number; rceptNo: string },
  question: string,
  o: { budget?: number; vector?: number[]; keywords?: string[] } = {},
) {
  return retrieveContext(db, {
    reportId: seeded.reportId,
    rceptNo: seeded.rceptNo,
    embedModel: MODEL,
    vector: o.vector ?? fakeVector(question),
    keywords: o.keywords ?? extractKeywords(question),
    budget: o.budget ?? QA_CONTEXT_MAX_CHARS,
  });
}

describe('상수·예산 식', () => {
  it('상수: 다리별 후보 50, 발췌 12개, 12,000자, 문단 해석 후보 24', () => {
    expect(QA_CANDIDATES_PER_LEG).toBe(50);
    expect(QA_TOP_K).toBe(12);
    expect(QA_CONTEXT_MAX_CHARS).toBe(12_000);
    expect(QA_RESOLVE_CANDIDATES).toBe(24);
  });

  it('contextBudget = min(12,000, maxChars − 질문 블록 − 256 − 문서 래퍼), 음수가 되면 0', () => {
    expect(contextBudget(30_000, 100)).toBe(12_000);
    expect(contextBudget(5_000, 100)).toBe(5_000 - 100 - 256 - DOCUMENT_WRAPPER_CHARS);
    expect(contextBudget(300, 100)).toBe(0);
    expect(contextBudget(0, 0)).toBe(0);
    // 질문 블록이 길수록 줄어든다
    expect(contextBudget(5_000, 600)).toBeLessThan(contextBudget(5_000, 100));
  });
});

describe('보고서 범위와 현재·ready 조건 (P2-12)', () => {
  it('두 보고서의 본문이 거의 같아도 선택한 보고서의 청크·문단만 나온다 (벡터·키워드 양쪽, 프롬프트 문단 포함)', async () => {
    const common = Array.from(
      { length: 5 },
      (_, i) => `공통 문단 ${i} 의 반도체 매출액 설명입니다`,
    );
    const a = await seedQaReport(db, clock, {
      rceptNo: '20260301000001',
      fiscalPeriod: '2025.12',
      files: [
        {
          fileName: 'a.xml',
          paragraphs: [...common.map((t) => para(t)), para('보고서에이 고유 문장입니다 AAAUNIQ')],
        },
      ],
    });
    const b = await seedQaReport(db, clock, {
      rceptNo: '20260301000002',
      fiscalPeriod: '2024.12',
      files: [
        {
          fileName: 'b.xml',
          paragraphs: [...common.map((t) => para(t)), para('보고서비 고유 문장입니다 BBBUNIQ')],
        },
      ],
    });
    // B 의 청크가 질문에 더 가깝도록 (질문과 같은 임베딩) 만든다 — 범위 밖이면 B 가 먼저 나올 것이다
    const q = '반도체 매출액 설명';
    await db.execute(sql`
      UPDATE report_chunk SET embedding = ${`[${fakeVector(q).join(',')}]`}::vector
      WHERE report_id = ${b.reportId} AND chunk_no = 0
    `);
    const r = await retrieve(a, q);
    const text = JSON.stringify(r.excerpts);
    expect(text).not.toContain('BBBUNIQ');
    expect(r.excerpts.length).toBeGreaterThan(0);
    for (const e of r.excerpts) for (const p of e.paragraphs) expect(p.fileName).toBe('a.xml');
    // 두 다리 모두 선택한 보고서의 청크 번호만 (A 는 6청크)
    expect((await vectorLeg(db, a.reportId, MODEL, fakeVector(q))).sort()).toEqual([
      0, 1, 2, 3, 4, 5,
    ]);
    expect((await keywordLeg(db, a.reportId, ['반도체'])).every((n) => n >= 0 && n <= 4)).toBe(
      true,
    );
    // 프롬프트 입력에도 B 의 문단이 없다
    const input = buildQaInput(q, r.excerpts);
    expect(input.user).not.toContain('BBBUNIQ');
    expect(input.user).toContain('공통 문단');
  });

  it('대체된(is_current=false) 보고서는 청크가 남아 있어도 두 다리 모두 비어 있다', async () => {
    const s = await seedQaReport(db, clock);
    await db.update(report).set({ isCurrent: false, supersededAt: clock.now() });
    expect(await vectorLeg(db, s.reportId, MODEL, fakeVector('x'))).toEqual([]);
    expect(await keywordLeg(db, s.reportId, ['반도체', '매출액'])).toEqual([]);
    expect((await retrieve(s, '반도체 매출액은?')).excerpts).toEqual([]);
  });

  it.each(['queued', 'indexing', 'failed', 'waiting_source'] as const)(
    'ready 가 아닌 보고서(%s)는 두 다리 모두 비어 있다',
    async (status) => {
      const s = await seedQaReport(db, clock);
      await db.update(report).set({ indexStatus: status });
      expect(await vectorLeg(db, s.reportId, MODEL, fakeVector('x'))).toEqual([]);
      expect(await keywordLeg(db, s.reportId, ['반도체'])).toEqual([]);
    },
  );

  it('벡터 다리는 청크의 임베딩 모델이 같은 것만, 임베딩이 없는 청크는 제외한다', async () => {
    const s = await seedQaReport(db, clock, {
      files: [{ fileName: 'a.xml', paragraphs: [para('가'), para('나'), para('다')] }],
      chunks: [
        { startSeq: 0, endSeq: 0, embedText: 'q' },
        { startSeq: 1, endSeq: 1, embedText: 'q', embedModel: 'other-model' },
        { startSeq: 2, endSeq: 2, embedded: false },
      ],
    });
    expect(await vectorLeg(db, s.reportId, MODEL, fakeVector('q'))).toEqual([0]);
    expect(await vectorLeg(db, s.reportId, 'other-model', fakeVector('q'))).toEqual([1]);
    expect(await vectorLeg(db, s.reportId, 'none-such', fakeVector('q'))).toEqual([]);
  });

  it('없는 보고서 ID 는 빈 결과다', async () => {
    expect(await vectorLeg(db, 999_999, MODEL, fakeVector('x'))).toEqual([]);
    expect(await keywordLeg(db, 999_999, ['반도체'])).toEqual([]);
  });
});

describe('벡터 다리 (정확 검색)', () => {
  it('질문과 같은 임베딩을 가진 청크가 1위이고 나머지는 거리 순이며 동점은 chunk_no 오름차순이다', async () => {
    const texts = ['첫째', '둘째', '셋째', '넷째', '다섯째'];
    const s = await seedQaReport(db, clock, {
      files: [{ fileName: 'a.xml', paragraphs: texts.map((t) => para(t)) }],
      chunks: texts.map((_, i) => ({
        startSeq: i,
        endSeq: i,
        embedText: i === 3 ? 'QUESTION' : i === 1 || i === 4 ? 'TIE' : `other-${i}`,
      })),
    });
    const out = await vectorLeg(db, s.reportId, MODEL, fakeVector('QUESTION'));
    expect(out[0]).toBe(3);
    expect(out).toHaveLength(5);
    // 동점(같은 임베딩 TIE)인 1, 4 는 번호 순서로 나온다
    expect(out.indexOf(1)).toBeLessThan(out.indexOf(4));
    // 결정적이다
    expect(await vectorLeg(db, s.reportId, MODEL, fakeVector('QUESTION'))).toEqual(out);
  });

  it('후보는 최대 50개다', async () => {
    const paragraphs = Array.from({ length: 60 }, (_, i) => para(`문단 번호 ${i}`));
    const s = await seedQaReport(db, clock, { files: [{ fileName: 'a.xml', paragraphs }] });
    expect(await vectorLeg(db, s.reportId, MODEL, fakeVector('q'))).toHaveLength(50);
  });
});

describe('키워드 다리 (pg_trgm <% + word_similarity 합)', () => {
  it('키워드가 없으면 빈 목록이고 쿼리를 보내지 않는다', async () => {
    const s = await seedQaReport(db, clock);
    expect(await keywordLeg(db, s.reportId, [])).toEqual([]);
  });

  it('본문에 키워드가 있는 청크만, 여러 키워드가 맞는 청크가 앞선다', async () => {
    const s = await seedQaReport(db, clock, {
      files: [
        {
          fileName: 'a.xml',
          paragraphs: [
            para('반도체 사업의 개요입니다'),
            para('반도체 매출액이 크게 늘었습니다'),
            para('전혀 다른 내용의 문단입니다'),
            para('매출액 추이를 설명합니다'),
          ],
        },
      ],
    });
    const out = await keywordLeg(db, s.reportId, ['반도체', '매출액']);
    expect(out[0]).toBe(1); // 두 키워드가 모두 맞는 청크
    expect(out).toEqual(expect.arrayContaining([0, 3]));
    expect(out).not.toContain(2);
  });

  it('맞는 청크가 없으면 빈 목록이다', async () => {
    const s = await seedQaReport(db, clock);
    expect(await keywordLeg(db, s.reportId, ['zzqxvwk'])).toEqual([]);
  });

  it('SQL 메타문자·LIKE 와일드카드·역슬래시가 있는 키워드도 안전하게 처리된다 (파라미터 바인딩)', async () => {
    const s = await seedQaReport(db, clock);
    const hostile = [
      "'; DROP TABLE report; --",
      '%',
      '_',
      '\\',
      '반도체"; SELECT 1',
      '<document>',
      '\u0000x'.replace('\u0000', ''),
    ];
    for (const k of hostile) {
      const out = await keywordLeg(db, s.reportId, [k]);
      expect(Array.isArray(out)).toBe(true);
    }
    // 테이블이 그대로 있다
    const res = await db.execute(sql`SELECT count(*)::int AS n FROM report`);
    expect((res.rows[0] as { n: number }).n).toBe(1);
  });

  it('후보는 최대 50개다', async () => {
    const paragraphs = Array.from({ length: 60 }, (_, i) => para(`반도체 부문 문단 ${i}`));
    const s = await seedQaReport(db, clock, { files: [{ fileName: 'a.xml', paragraphs }] });
    expect(await keywordLeg(db, s.reportId, ['반도체'])).toHaveLength(50);
  });
});

describe('RRF 결합과 발췌 순서', () => {
  it('두 다리에 모두 있는 청크가 한쪽에만 있는 청크보다 먼저 나온다', async () => {
    const q = '영업이익 질문';
    const s = await seedQaReport(db, clock, {
      files: [
        {
          fileName: 'a.xml',
          paragraphs: [
            para('벡터에만 가까운 문단입니다'), // 0: 벡터 1위, 키워드 없음
            para('영업이익 이 키워드에만 맞는 문단입니다'), // 1: 키워드만
            para('영업이익 도 맞고 벡터도 가까운 문단입니다'), // 2: 둘 다
            para('아무 관련 없는 문단입니다'), // 3
          ],
        },
      ],
      chunks: [
        { startSeq: 0, endSeq: 0, embedText: q },
        { startSeq: 1, endSeq: 1, embedText: 'far-1' },
        { startSeq: 2, endSeq: 2, embedText: q },
        { startSeq: 3, endSeq: 3, embedText: 'far-3' },
      ],
    });
    // 벡터: 0, 2 동점(번호 순 0 → 2), 키워드: 1, 2 만 맞는다.
    // 점수(RRF k=60): 청크 2 = 벡터 2위 + 키워드 1~2위 > 청크 0 = 벡터 1위뿐. 아무 다리에도 강하지 않은 청크 3 이 꼴찌다.
    // (청크 1 과 2 는 점수가 거의 같아 1위를 단정하지 않는다)
    const r = await retrieve(s, q, { keywords: ['영업이익'] });
    const used = r.stats.used;
    expect(used.indexOf(2)).toBeLessThan(used.indexOf(0));
    expect(used.indexOf(1)).toBeLessThan(used.indexOf(0));
    expect(used.at(-1)).toBe(3);
    expect([...used].sort()).toEqual([0, 1, 2, 3]);
    expect(r.stats.vector).toBe(4);
    expect(r.stats.keyword).toBeGreaterThanOrEqual(2);
    expect(r.stats.keywords).toBe(1);
  });

  it('키워드가 없으면 벡터 다리만 쓴다 (keyword 0, 순서는 벡터 순서)', async () => {
    const s = await seedQaReport(db, clock, {
      files: [{ fileName: 'a.xml', paragraphs: [para('가가가'), para('나나나'), para('다다다')] }],
      chunks: [
        { startSeq: 0, endSeq: 0, embedText: 'far' },
        { startSeq: 1, endSeq: 1, embedText: 'Q' },
        { startSeq: 2, endSeq: 2, embedText: 'far2' },
      ],
    });
    const r = await retrieve(s, 'Q', { keywords: [] });
    expect(r.stats.keyword).toBe(0);
    expect(r.stats.keywords).toBe(0);
    expect(r.stats.used[0]).toBe(1);
  });
});

describe('문단 해석·발췌 구성', () => {
  it('발췌는 청크의 제목 경로·표 맥락과 문단(파일 번호·para_id·원문 텍스트)을 seq 순서로 담는다', async () => {
    const s = await seedQaReport(db, clock, {
      files: [
        {
          fileName: 'main.xml',
          paragraphs: [
            para('II. 사업의 내용', 'heading'),
            para('첫 문단입니다 본문'),
            para('구분 | 금액', 'table_row'),
            para('매출 | 100', 'table_row'),
          ],
        },
        { fileName: 'attach.xml', paragraphs: [para('첨부 문서의 문단입니다')] },
      ],
      chunks: [
        {
          fileName: 'main.xml',
          startSeq: 0,
          endSeq: 1,
          headingPath: ['II. 사업의 내용'],
          embedText: 'Q',
        },
        {
          fileName: 'main.xml',
          startSeq: 2,
          endSeq: 3,
          headingPath: ['II. 사업의 내용'],
          tableContext: '첫 문단입니다 본문',
          embedText: 'far',
        },
        { fileName: 'attach.xml', startSeq: 0, endSeq: 0, headingPath: [], embedText: 'far2' },
      ],
    });
    const r = await retrieve(s, 'Q', { keywords: [] });
    expect(r.excerpts).toHaveLength(3);
    expect(r.excerpts[0]).toEqual({
      chunkNo: 0,
      headingPath: ['II. 사업의 내용'],
      tableContext: null,
      paragraphs: [
        { fileName: 'main.xml', fileSeq: 0, paraId: 'p00000', text: 'II. 사업의 내용' },
        { fileName: 'main.xml', fileSeq: 0, paraId: 'p00001', text: '첫 문단입니다 본문' },
      ],
    });
    const table = r.excerpts.find((e) => e.chunkNo === 1)!;
    expect(table.tableContext).toBe('첫 문단입니다 본문');
    expect(table.paragraphs.map((p) => p.paraId)).toEqual(['p00002', 'p00003']);
    // 다른 파일의 문단은 파일 번호가 1 이다 (프롬프트 라벨 f2)
    const attach = r.excerpts.find((e) => e.chunkNo === 2)!;
    expect(attach.paragraphs).toEqual([
      { fileName: 'attach.xml', fileSeq: 1, paraId: 'p00000', text: '첨부 문서의 문단입니다' },
    ]);
    const input = buildQaInput('Q', r.excerpts);
    expect(input.user).toContain('[f1.p00001] 첫 문단입니다 본문');
    expect(input.user).toContain('[f2.p00000] 첨부 문서의 문단입니다');
  });

  it('같은 문단을 다루는 조각 청크는 원문 문단 전체를 한 번만 가져온다 (두 번째 조각은 새 문단이 없어 건너뜀)', async () => {
    const long = `긴 문단 ${'가나다라마바사아자차 '.repeat(250)}끝.`;
    expect(long.length).toBeGreaterThan(2000);
    const s = await seedQaReport(db, clock, {
      files: [
        {
          fileName: 'a.xml',
          paragraphs: [para('앞 문단입니다'), para(long), para('뒤 문단입니다')],
        },
      ],
      chunks: [
        { startSeq: 0, endSeq: 0, embedText: 'far-a' },
        // 같은 seq 1 을 나눈 조각 두 개 (본문은 조각, 문단은 전체)
        { startSeq: 1, endSeq: 1, body: long.slice(0, 1800), embedText: 'Q' },
        { startSeq: 1, endSeq: 1, body: long.slice(1800), embedText: 'Q' },
        { startSeq: 2, endSeq: 2, embedText: 'far-b' },
      ],
    });
    const r = await retrieve(s, 'Q', { keywords: [] });
    const occurrences = r.excerpts
      .flatMap((e) => e.paragraphs)
      .filter((p) => p.paraId === 'p00001');
    expect(occurrences).toHaveLength(1);
    expect(occurrences[0]!.text).toBe(long);
    // 조각 청크 둘 중 하나만 발췌가 된다
    expect(r.excerpts.filter((e) => e.chunkNo === 1 || e.chunkNo === 2)).toHaveLength(1);
    expect(r.stats.used).not.toContain(undefined);
  });

  it('한 청크가 문단 수천 개에 걸쳐도 문단 해석이 성공한다 (unnest 로 바인드 매개변수 수가 일정)', async () => {
    // 5,000 문단 × 2 파일: 문단마다 키를 매개변수로 펼치던 방식이면 65,535 개 한도에 걸릴 크기다
    const n = 5000;
    const mk = (tag: string) =>
      Array.from({ length: n }, (_, i) => para(`${tag} 문단 ${i} 반도체`));
    const s = await seedQaReport(db, clock, {
      files: [
        { fileName: 'big-a.xml', paragraphs: mk('가') },
        { fileName: 'big-b.xml', paragraphs: mk('나') },
      ],
      chunks: [
        { fileName: 'big-a.xml', startSeq: 0, endSeq: n - 1, embedText: 'Q' },
        { fileName: 'big-b.xml', startSeq: 0, endSeq: n - 1, embedText: 'far' },
      ],
    });
    const r = await retrieve(s, 'Q', { keywords: [], budget: 10_000_000 });
    expect(r.excerpts).toHaveLength(2);
    const [a, b] = r.excerpts;
    expect(a!.paragraphs).toHaveLength(n);
    expect(b!.paragraphs).toHaveLength(n);
    // seq 순서·파일 번호·원문 텍스트가 정확하다
    expect(a!.paragraphs[0]).toMatchObject({ fileName: 'big-a.xml', fileSeq: 0, paraId: 'p00000' });
    expect(a!.paragraphs[n - 1]).toMatchObject({
      fileName: 'big-a.xml',
      paraId: `p${String(n - 1).padStart(5, '0')}`,
      text: `가 문단 ${n - 1} 반도체`,
    });
    expect(b!.paragraphs[123]).toMatchObject({
      fileName: 'big-b.xml',
      fileSeq: 1,
      text: '나 문단 123 반도체',
    });
    expect(a!.paragraphs.map((p) => p.paraId)).toEqual(
      Array.from({ length: n }, (_, i) => `p${String(i).padStart(5, '0')}`),
    );
  });

  it('앞 발췌가 이미 담은 문단은 뒤 발췌에서 빠진다 (겹치는 범위)', async () => {
    const s = await seedQaReport(db, clock, {
      files: [
        { fileName: 'a.xml', paragraphs: [para('문단 영'), para('문단 일'), para('문단 이')] },
      ],
      chunks: [
        { startSeq: 0, endSeq: 1, embedText: 'Q' },
        { startSeq: 1, endSeq: 2, embedText: 'far' },
      ],
    });
    const r = await retrieve(s, 'Q', { keywords: [] });
    expect(r.excerpts[0]!.paragraphs.map((p) => p.paraId)).toEqual(['p00000', 'p00001']);
    expect(r.excerpts[1]!.paragraphs.map((p) => p.paraId)).toEqual(['p00002']);
  });
});

describe('예산 채우기', () => {
  it('너무 큰 발췌는 건너뛰고 다음 후보를 시도한다 (skip-too-big)', async () => {
    const big = `큰 문단 ${'가'.repeat(1500)}`;
    const small = '작은 문단입니다';
    const s = await seedQaReport(db, clock, {
      files: [{ fileName: 'a.xml', paragraphs: [para(big), para(small)] }],
      chunks: [
        { startSeq: 0, endSeq: 0, body: 'big', embedText: 'Q' },
        { startSeq: 1, endSeq: 1, body: 'small', embedText: 'far' },
      ],
    });
    // 큰 발췌(1순위)는 예산 초과, 작은 발췌(2순위)는 들어간다
    const r = await retrieve(s, 'Q', { keywords: [], budget: 400 });
    expect(r.excerpts.map((e) => e.chunkNo)).toEqual([1]);
    expect(r.contextChars).toBeLessThanOrEqual(400);
    // 예산이 넉넉하면 둘 다, 1순위가 먼저
    const wide = await retrieve(s, 'Q', { keywords: [], budget: 12_000 });
    expect(wide.excerpts.map((e) => e.chunkNo)).toEqual([0, 1]);
  });

  it('예산이 0 이면 발췌가 없다', async () => {
    const s = await seedQaReport(db, clock);
    expect((await retrieve(s, 'Q', { budget: 0 })).excerpts).toEqual([]);
  });

  it('발췌는 최대 12개다 (청크가 30개여도)', async () => {
    const paragraphs = Array.from({ length: 30 }, (_, i) => para(`짧은 문단 ${i} 입니다`));
    const s = await seedQaReport(db, clock, { files: [{ fileName: 'a.xml', paragraphs }] });
    const r = await retrieve(s, '질문 짧은', { keywords: [] });
    expect(r.excerpts).toHaveLength(QA_TOP_K);
    expect(r.stats.used).toHaveLength(QA_TOP_K);
    expect(r.stats.vector).toBe(30);
  });

  it('문단 해석 후보는 결합 상위 24개이고, 발췌 글자 수 합은 예산(12,000자)을 넘지 않는다', async () => {
    const paragraphs = Array.from({ length: 40 }, (_, i) =>
      para(`문단 ${i} ${'가나다라마바사 '.repeat(250)}끝`),
    );
    const s = await seedQaReport(db, clock, { files: [{ fileName: 'a.xml', paragraphs }] });
    const r = await retrieve(s, '질문 가나다라마바사', { keywords: [] });
    expect(r.contextChars).toBeLessThanOrEqual(QA_CONTEXT_MAX_CHARS);
    expect(r.excerpts.length).toBeLessThan(QA_TOP_K); // 글자 예산이 먼저 찬다
    expect(r.excerpts.length).toBeGreaterThan(0);
    // 글자 수 합은 발췌 블록 합과 같다
    expect(r.contextChars).toBe(r.excerpts.reduce((n, e, i) => n + excerptBlockChars(i + 1, e), 0));
    const input = buildQaInput('질문', r.excerpts);
    expect(input.inputChars).toBe(
      buildQuestionBlock('질문').length + DOCUMENT_WRAPPER_CHARS + r.contextChars,
    );
  });

  it('buildExcerpts: fused 순서를 그대로 쓰고 존재하지 않는 chunk_no 는 건너뛴다', async () => {
    const s = await seedQaReport(db, clock);
    const out = await buildExcerpts(db, {
      reportId: s.reportId,
      rceptNo: s.rceptNo,
      fused: [999, 2, 0],
      budget: 12_000,
    });
    expect(out.excerpts.map((e) => e.chunkNo)).toEqual([2, 0]);
  });

  it('buildExcerpts: fused 가 비면 빈 결과다', async () => {
    const s = await seedQaReport(db, clock);
    expect(
      await buildExcerpts(db, { reportId: s.reportId, rceptNo: s.rceptNo, fused: [], budget: 100 }),
    ).toEqual({ excerpts: [], contextChars: 0, budgetSkipped: 0 });
  });

  it('buildExcerpts: 예산이 모든 블록보다 작으면 발췌 0개이고 budgetSkipped 는 건너뛴 후보 수다', async () => {
    const paragraphs = Array.from({ length: 3 }, (_, i) => para(`문단 ${i} ${'가'.repeat(600)}`));
    const s = await seedQaReport(db, clock, { files: [{ fileName: 'a.xml', paragraphs }] });
    const out = await buildExcerpts(db, {
      reportId: s.reportId,
      rceptNo: s.rceptNo,
      fused: [0, 1, 2],
      budget: 100,
    });
    expect(out.excerpts).toEqual([]);
    expect(out.contextChars).toBe(0);
    expect(out.budgetSkipped).toBe(3);
  });

  it('buildExcerpts: 존재하지 않는 chunk_no 만 있으면 budgetSkipped 는 0이다 (예산 때문이 아님)', async () => {
    const s = await seedQaReport(db, clock);
    const out = await buildExcerpts(db, {
      reportId: s.reportId,
      rceptNo: s.rceptNo,
      fused: [998, 999],
      budget: 100,
    });
    expect(out).toEqual({ excerpts: [], contextChars: 0, budgetSkipped: 0 });
  });

  it('buildExcerpts: 일부만 들어가면 발췌는 있고 budgetSkipped >= 1 이다', async () => {
    const big = `큰 문단 ${'가'.repeat(1500)}`;
    const s = await seedQaReport(db, clock, {
      files: [
        { fileName: 'a.xml', paragraphs: [para('작은 문단입니다'), para(big), para(big + '나')] },
      ],
      chunks: [
        { startSeq: 0, endSeq: 0, body: 'small', embedText: 'Q' },
        { startSeq: 1, endSeq: 1, body: 'big1', embedText: 'far' },
        { startSeq: 2, endSeq: 2, body: 'big2', embedText: 'far2' },
      ],
    });
    const out = await buildExcerpts(db, {
      reportId: s.reportId,
      rceptNo: s.rceptNo,
      fused: [0, 1, 2],
      budget: 400,
    });
    expect(out.excerpts.map((e) => e.chunkNo)).toEqual([0]);
    expect(out.budgetSkipped).toBe(2);
  });
});

describe('청크 명세 타입 (시드 헬퍼 자체 검증)', () => {
  it('seedQaReport 는 문단 수만큼 청크를 만들고 report 를 ready 로 둔다', async () => {
    const s = await seedQaReport(db, clock);
    const [r] = await db.select().from(report);
    expect(r).toMatchObject({
      indexStatus: 'ready',
      embedModel: 'bge-m3',
      chunkCount: s.chunkCount,
      isCurrent: true,
    });
    const spec: QaChunkSpec | undefined = undefined;
    expect(spec).toBeUndefined();
  });
});
