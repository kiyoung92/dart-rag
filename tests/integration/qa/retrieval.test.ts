// P2-M3 M3-4 (P2-12): Q&A 검색 — 보고서 1건 범위(현재·ready 조인), 벡터 정확 검색, 키워드 다리(P2-M5 K5: 부분 문자열 IDF), RRF 결합,
// 문단 해석(PK 조회), 예산 채우기(너무 큰 발췌 건너뜀·최대 12개·12,000자), 조각 청크의 문단 1회 포함.
// 실제 임베딩 서버 없이 결정적 가짜 벡터(fakeVector)를 쓴다.
import { eq, sql } from 'drizzle-orm';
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

describe('키워드 다리 (P2-M5 K5, ADR-076: 부분 문자열 IDF 점수)', () => {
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

/**
 * K5 점수 검증용 시드: bodies[i] 가 chunk_no i 의 본문이다 (문단 텍스트는 본문과 무관한 자리표시자).
 * 필러 본문에는 시험 키워드가 들어 있지 않아야 한다
 */
async function seedBodies(bodies: string[], rceptNo = '20260301000001', fiscalPeriod = '2025.12') {
  return seedQaReport(db, clock, {
    rceptNo,
    fiscalPeriod,
    files: [{ fileName: 'a.xml', paragraphs: bodies.map((_, i) => para(`자리표시자 문단 ${i}`)) }],
    chunks: bodies.map((body, i) => ({
      startSeq: i,
      endSeq: i,
      body,
      embedText: `e-${rceptNo}-${i}`,
    })),
  });
}
const filler = (i: number) => `관련 없는 필러 문단 ${i} 입니다`;
/** body 안 부분 문자열 k 의 겹치지 않는 출현 횟수 (SQL 의 replace 길이 차 방식과 독립인 구현) */
const countOccurrences = (body: string, k: string) => body.split(k).length - 1;

describe('키워드 다리 — K5 점수 규칙 (IDF · tf · 동점 · 리터럴 · DISTINCT)', () => {
  it('더 드문 키워드(df 작음)가 맞는 청크가, 흔한 키워드만 맞는 청크보다 앞선다 (IDF) — chunk_no 가 더 커도', async () => {
    // N=12. 흔한말 df=6 (chunk 0~5), 희귀어 df=1 (chunk 9). 둘 다 tf=1
    const bodies = Array.from({ length: 12 }, (_, i) =>
      i <= 5 ? `${filler(i)} 흔한말` : i === 9 ? `${filler(i)} 희귀어` : filler(i),
    );
    const s = await seedBodies(bodies);
    const out = await keywordLeg(db, s.reportId, ['흔한말', '희귀어']);
    expect(out[0]).toBe(9);
    // 흔한 키워드 청크는 동점이므로 chunk_no 오름차순으로 뒤따른다
    expect(out).toEqual([9, 0, 1, 2, 3, 4, 5]);
    // 키워드를 하나도 포함하지 않는 청크는 나오지 않는다
    for (const n of [6, 7, 8, 10, 11]) expect(out).not.toContain(n);
  });

  it('두 키워드가 모두 맞는 청크가 하나만 맞는 청크보다 앞선다 (점수 합)', async () => {
    const bodies = [
      `${filler(0)} 알파`, // 알파 df=3
      `${filler(1)} 베타`, // 베타 df=3
      `${filler(2)} 알파 베타`,
      `${filler(3)} 알파`,
      `${filler(4)} 베타`,
      filler(5),
    ];
    const s = await seedBodies(bodies);
    const out = await keywordLeg(db, s.reportId, ['알파', '베타']);
    expect(out[0]).toBe(2);
    expect(out).toEqual([2, 0, 1, 3, 4]);
  });

  it('같은 키워드 점수는 본문 출현 횟수(tf)가 많은 청크가 앞선다 (chunk_no 가 더 커도)', async () => {
    const bodies = [
      `${filler(0)} 반도체`, // tf 1
      filler(1),
      `${filler(2)} 반도체 반도체`, // tf 2
      `${filler(3)} 반도체 사이 반도체 사이 반도체`, // tf 3
      filler(4),
      `${filler(5)} 반도체`, // tf 1
    ];
    const s = await seedBodies(bodies);
    expect(await keywordLeg(db, s.reportId, ['반도체'])).toEqual([3, 2, 0, 5]);
  });

  it('tf 는 겹치지 않는 출현 횟수다 (같은 글자가 이어진 키워드도 리터럴로 센다)', async () => {
    // '가가' 는 '가가가가' 에서 겹치지 않게 2번, '가가가' 에서 1번 센다 → 2번 청크가 앞선다
    const bodies = [`${filler(0)} 가가가`, filler(1), `${filler(2)} 가가가가`, filler(3)];
    const s = await seedBodies(bodies);
    expect(await keywordLeg(db, s.reportId, ['가가'])).toEqual([2, 0]);
  });

  it('점수가 같으면 chunk_no 오름차순이고 결과는 결정적이다', async () => {
    const bodies = [
      filler(0),
      `${filler(1)} 동점어`,
      `${filler(2)} 동점어`,
      filler(3),
      `${filler(4)} 동점어`,
    ];
    const s = await seedBodies(bodies);
    const a = await keywordLeg(db, s.reportId, ['동점어']);
    expect(a).toEqual([1, 2, 4]);
    for (let i = 0; i < 3; i++) expect(await keywordLeg(db, s.reportId, ['동점어'])).toEqual(a);
  });

  it('본문에 한 번도 나오지 않는 키워드(df=0)는 점수에 기여하지 않는다 (있는 키워드만 쓴 결과와 같다)', async () => {
    const bodies = [
      `${filler(0)} 반도체`,
      `${filler(1)} 반도체 매출액`,
      filler(2),
      `${filler(3)} 매출액`,
    ];
    const s = await seedBodies(bodies);
    const base = await keywordLeg(db, s.reportId, ['반도체', '매출액']);
    expect(base[0]).toBe(1);
    expect(
      await keywordLeg(db, s.reportId, ['반도체', '매출액', '없는키워드영', '없는키워드일']),
    ).toEqual(base);
    expect(await keywordLeg(db, s.reportId, ['없는키워드영', '반도체', '매출액'])).toEqual(base);
    // 모두 df=0 이면 빈 목록
    expect(await keywordLeg(db, s.reportId, ['없는키워드영', '없는키워드일'])).toEqual([]);
  });

  it('빈 문자열 키워드는 무시한다 (모든 청크에 맞지 않는다)', async () => {
    const bodies = [`${filler(0)} 반도체`, filler(1), filler(2)];
    const s = await seedBodies(bodies);
    expect(await keywordLeg(db, s.reportId, [''])).toEqual([]);
    expect(await keywordLeg(db, s.reportId, ['', '반도체'])).toEqual([0]);
  });

  it('중복된 키워드는 한 번만 센다 (DISTINCT) — 중복해도 점수·순서가 달라지지 않는다', async () => {
    // 알파: chunk 4 에만, 베타: chunk 1 에만 (둘 다 df=1, tf=1 → 점수 동점, chunk_no 오름차순이면 [1, 4]).
    // 알파를 두 번 센다면 chunk 4 가 앞서 [4, 1] 이 된다
    const bodies = [
      filler(0),
      `${filler(1)} 베타`,
      filler(2),
      filler(3),
      `${filler(4)} 알파`,
      filler(5),
    ];
    const s = await seedBodies(bodies);
    expect(await keywordLeg(db, s.reportId, ['알파', '베타'])).toEqual([1, 4]);
    expect(await keywordLeg(db, s.reportId, ['알파', '알파', '알파', '베타'])).toEqual([1, 4]);
    expect(await keywordLeg(db, s.reportId, ['알파', '알파'])).toEqual(
      await keywordLeg(db, s.reportId, ['알파']),
    );
  });

  it("'%' · '_' · '\\' 키워드는 LIKE 와일드카드·이스케이프가 아니라 리터럴로 맞춘다", async () => {
    const bodies = [
      filler(0), // 어느 것도 없음 ('%' 가 모두에 맞으면 여기도 나온다)
      `${filler(1)} 이익률 12% 증가`, // %
      `${filler(2)} 변수 snake_case 이름`, // _
      `${filler(3)} 경로 C:\\dir\\file`, // \
      `${filler(4)} 100%% 와 a_b`, // % 2번, _ 1번
      '평범한 문장입니다',
    ];
    // 필러에는 '_' 가 없어야 한다 (위 필러 문구 확인)
    expect(bodies.filter((b) => b.includes('_')).length).toBe(2);
    const s = await seedBodies(bodies);
    // '%' : chunk 1(tf 1), chunk 4(tf 2) 만. tf 가 큰 4 가 앞선다. LIKE 라면 모든 청크에 맞는다
    expect(await keywordLeg(db, s.reportId, ['%'])).toEqual([4, 1]);
    // '_' : chunk 2, 4 만 (LIKE 라면 한 글자 와일드카드라 전부 맞는다)
    expect(await keywordLeg(db, s.reportId, ['_'])).toEqual([2, 4]);
    // '\' : chunk 3 만 (이스케이프 문자로 해석되지 않는다)
    expect(await keywordLeg(db, s.reportId, ['\\'])).toEqual([3]);
    // 여러 개가 섞여도 각자 리터럴
    expect((await keywordLeg(db, s.reportId, ['%', '_', '\\'])).sort()).toEqual([1, 2, 3, 4]);
  });

  it('독립적으로 구현한 점수식(IDF × (1+ln tf), 동점은 chunk_no)과 순위가 일치한다', async () => {
    const N = 40;
    const bodies = Array.from({ length: N }, (_, i) => {
      const parts = [filler(i)];
      if (i % 2 === 0) parts.push('가나'); // df 20
      if (i % 3 === 0) parts.push(...Array<string>((i % 4) + 1).fill('다라')); // df 14, tf 1~4
      if (i % 7 === 0) parts.push('마바', '마바'); // df 6, tf 2
      if (i === 11) parts.push('사아'); // df 1
      return parts.join(' ');
    });
    const keywords = ['가나', '다라', '마바', '사아', '없는말'];
    const s = await seedBodies(bodies);
    const df = new Map(
      keywords.map((k) => [k, bodies.filter((b) => countOccurrences(b, k) > 0).length] as const),
    );
    const expected = bodies
      .map((b, i) => {
        let score = 0;
        for (const k of keywords) {
          const tf = countOccurrences(b, k);
          if (tf > 0) score += Math.log((N + 1) / (df.get(k)! + 0.5)) * (1 + Math.log(tf));
        }
        return { i, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || a.i - b.i)
      .slice(0, QA_CANDIDATES_PER_LEG)
      .map((x) => x.i);
    expect(expected.length).toBeGreaterThan(10);
    expect(await keywordLeg(db, s.reportId, keywords)).toEqual(expected);
  });

  it('df·N 은 선택한 보고서 안에서만 센다 (다른 보고서의 청크가 많아도 순위가 달라지지 않는다)', async () => {
    // 보고서 A: N=8, 흔한말 df=4 (chunk 0~3), 희귀어 df=1 (chunk 5)
    const a = await seedBodies(
      Array.from({ length: 8 }, (_, i) =>
        i <= 3 ? `${filler(i)} 흔한말` : i === 5 ? `${filler(i)} 희귀어` : filler(i),
      ),
      '20260301000001',
      '2025.12',
    );
    // 보고서 B: 흔한말·희귀어가 모든 청크(20개)에 있다 — 전역 df 였다면 희귀어도 흔해진다
    const b = await seedBodies(
      Array.from({ length: 20 }, (_, i) => `${filler(i)} 흔한말 희귀어`),
      '20260301000002',
      '2024.12',
    );
    const outA = await keywordLeg(db, a.reportId, ['흔한말', '희귀어']);
    expect(outA).toEqual([5, 0, 1, 2, 3]);
    // B 는 두 키워드 모두 df=N 이라 점수가 같고, 후보 상한 50 안에서 chunk_no 오름차순 20개다
    expect(await keywordLeg(db, b.reportId, ['흔한말', '희귀어'])).toEqual(
      Array.from({ length: 20 }, (_, i) => i),
    );
  });

  it('대체된(is_current=false)·ready 가 아닌 보고서는 키워드가 본문에 있어도 비어 있고, 현재·ready 보고서는 그대로 맞는다', async () => {
    const cur = await seedBodies(
      [`${filler(0)} 반도체`, `${filler(1)} 매출액`],
      '20260301000001',
      '2025.12',
    );
    const old = await seedBodies(
      [`${filler(0)} 반도체`, `${filler(1)} 매출액`],
      '20260301000002',
      '2024.12',
    );
    const pending = await seedBodies([`${filler(0)} 반도체`], '20260301000003', '2023.12');
    await db
      .update(report)
      .set({ isCurrent: false, supersededAt: clock.now() })
      .where(eq(report.id, old.reportId));
    await db.update(report).set({ indexStatus: 'indexing' }).where(eq(report.id, pending.reportId));
    expect(await keywordLeg(db, cur.reportId, ['반도체', '매출액'])).toEqual([0, 1]);
    expect(await keywordLeg(db, old.reportId, ['반도체', '매출액'])).toEqual([]);
    expect(await keywordLeg(db, pending.reportId, ['반도체'])).toEqual([]);
  });
});

// P2-M5 리뷰 F1: 키워드·본문 모두 lower() 로 접어 대소문자 구분 없이 맞춘다 (영문 약어 HBM·DRAM)
describe('키워드 다리 — 대소문자 접기 (K5 lower())', () => {
  it("소문자 키워드 'hbm' 이 본문의 'HBM3E' 에 맞는다", async () => {
    const s = await seedBodies([filler(0), `${filler(1)} HBM3E 양산`, filler(2)]);
    expect(await keywordLeg(db, s.reportId, ['hbm'])).toEqual([1]);
  });

  it("역방향: 대문자 키워드 'HBM' 이 본문의 소문자 'hbm3e' 에 맞는다", async () => {
    const s = await seedBodies([filler(0), `${filler(1)} hbm3e 양산`, filler(2)]);
    expect(await keywordLeg(db, s.reportId, ['HBM'])).toEqual([1]);
  });

  it('혼합 대소문자 키워드·본문도 맞는다 (Hbm ↔ hBM)', async () => {
    const s = await seedBodies([filler(0), `${filler(1)} hBM 공급`, filler(2)]);
    expect(await keywordLeg(db, s.reportId, ['Hbm'])).toEqual([1]);
  });

  it('tf 도 대소문자를 구분하지 않는다: 대소문자가 섞인 3회 출현이 1회 출현보다 앞선다 (chunk_no 가 더 커도)', async () => {
    // 접지 않으면 'hbm' 은 chunk 2 에서 소문자 1회만 세어 chunk 0 과 동점 → [0, 2] 가 된다
    const s = await seedBodies([
      `${filler(0)} hbm`,
      filler(1),
      `${filler(2)} HBM hbm Hbm`,
      filler(3),
    ]);
    expect(await keywordLeg(db, s.reportId, ['hbm'])).toEqual([2, 0]);
  });

  it('df 도 대소문자를 구분하지 않는다: 철자가 다른 3개 청크에 나오면 흔한 키워드로 쳐서 희귀어가 앞선다', async () => {
    // 접지 않으면 'hbm' 은 소문자 chunk 1 만 맞아 df=1 이 되고 희귀어와 동점 → [1, 5] (chunk 0·2 는 빠진다)
    const bodies = [
      `${filler(0)} HBM`,
      `${filler(1)} hbm`,
      `${filler(2)} Hbm`,
      filler(3),
      filler(4),
      `${filler(5)} 희귀어`,
    ];
    const s = await seedBodies(bodies);
    expect(await keywordLeg(db, s.reportId, ['hbm', '희귀어'])).toEqual([5, 0, 1, 2]);
  });

  it("['HBM', 'hbm'] 은 접은 뒤 한 키워드로 센다 (이중 가산 없음)", async () => {
    // HBM(chunk 4) 과 베타(chunk 1) 는 df=1·tf=1 로 동점 → chunk_no 오름차순 [1, 4].
    // HBM 이 두 번 세어지면 chunk 4 가 앞서 [4, 1] 이 된다
    const bodies = [
      filler(0),
      `${filler(1)} 베타`,
      filler(2),
      filler(3),
      `${filler(4)} HBM`,
      filler(5),
    ];
    const s = await seedBodies(bodies);
    expect(await keywordLeg(db, s.reportId, ['HBM', 'hbm', '베타'])).toEqual([1, 4]);
    expect(await keywordLeg(db, s.reportId, ['HBM', 'hbm', 'Hbm', '베타'])).toEqual([1, 4]);
    expect(await keywordLeg(db, s.reportId, ['HBM', 'hbm'])).toEqual(
      await keywordLeg(db, s.reportId, ['hbm']),
    );
  });

  it('한글 키워드·본문은 그대로다: 한글과 영문이 섞인 키워드의 순위가 독립 구현과 일치한다', async () => {
    const bodies = [
      `${filler(0)} 반도체 HBM3E`,
      `${filler(1)} 반도체`,
      `${filler(2)} hbm`,
      filler(3),
      `${filler(4)} 매출액 반도체 반도체`,
    ];
    const s = await seedBodies(bodies);
    const keywords = ['반도체', 'hbm', '매출액'];
    // 독립 구현: lowercase 본문·키워드로 IDF × (1 + ln tf), 동점은 chunk_no 오름차순
    const lowered = bodies.map((b) => b.toLowerCase());
    const n = lowered.length;
    const score = new Map<number, number>();
    for (const k of keywords) {
      const df = lowered.filter((b) => b.includes(k)).length;
      if (df === 0) continue;
      lowered.forEach((b, i) => {
        const tf = countOccurrences(b, k);
        if (tf > 0) {
          score.set(i, (score.get(i) ?? 0) + Math.log((n + 1) / (df + 0.5)) * (1 + Math.log(tf)));
        }
      });
    }
    const expected = [...score.entries()]
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])
      .map(([i]) => i);
    expect(await keywordLeg(db, s.reportId, keywords)).toEqual(expected);
    // 한글 키워드만 쓴 결과에서도 한글 청크가 그대로 맞는다
    expect(await keywordLeg(db, s.reportId, ['반도체'])).toEqual([4, 0, 1]);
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
