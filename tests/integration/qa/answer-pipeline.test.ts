// P2-M3 M3-4~M3-10, M3-17: Q&A 답변 파이프라인 통합 — 실제 핸들러·작업 큐·테스트 DB + 가짜 임베딩 서버(FakeFetch) + 주입한 generate.
// 질문 임베딩 1회, llm_call 예약(pending → succeeded/failed), 검증·D7, 상한(사전 확인·잠금 재확인·요약과 독립),
// 제공자·설정·보고서 상태·임베딩 실패, 재시도 없음, 취소, 재실행 스킵, 스윕 뒤 저장 스킵, 로그·last_error 위생.
// 실제 Ollama·LLM·OpenDART 호출은 없다 (fetch 는 /api/embed 만 등록된 가짜).
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { LLM_JOB_ABORTED_MESSAGE } from '@/core/llm/jobs';
import { PERSIST_FAILED_MESSAGE } from '@/core/summaries/generate';
import { setProviderModel, upsertActiveProvider } from '@/core/llm-settings/repository';
import { QA_JSON_SCHEMA, QA_PROMPT_VERSION, QA_SYSTEM_PROMPT } from '@/core/qa/prompt';
import { sweepQaQuestions } from '@/core/qa/sweep';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import { documentParagraph } from '@/db/schema/documents';
import { adminAuditLog, jobs } from '@/db/schema/ops';
import { qaQuestion } from '@/db/schema/qa';
import { report } from '@/db/schema/reports';
import { deleteQaQuestion } from '@/server/qa';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import {
  connRefused,
  createEmbedFake,
  embedBody,
  embedInputsOf,
} from '../../support/embed-fixtures';
import { jsonResponse } from '../../support/fake-fetch';
import {
  Q_FABRICATED,
  Q_MARGIN,
  Q_REVENUE,
  Q_TABLE,
  REPORT_START,
  allCallsOf,
  answersOf,
  countRows,
  createQaHarness,
  qaCallsOf,
  qaCitationsOf,
  qaJson,
  questionOf,
  seedLlmCalls,
  seedQaReport,
  validQaOutput,
  type QaHarness,
  type SeededQaReport,
} from '../../support/qa';
import { createPipeline, seedSummaryAlert, summaryOf } from '../../support/summary-pipeline';
import {
  genResult,
  generateSpy,
  neverResolvingGenerate,
  validOutput as summaryValidOutput,
} from '../../support/summary-fixtures';

const { db, close } = createTestDb({ max: 10 });
const clock = createFakeClock(REPORT_START);

let seeded: SeededQaReport;

beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set(REPORT_START);
  await truncateAll(db);
  seeded = await seedQaReport(db, clock);
});
afterAll(async () => close());

const QUESTION = '반도체 부문의  매출액은 얼마인가요?';
const NORMALIZED = '반도체 부문의 매출액은 얼마인가요?';

const qaJobs = () => db.select().from(jobs).where(eq(jobs.queue, 'qa.answer')).orderBy(jobs.id);

function embedBodyOf(h: QaHarness, n = 0) {
  return JSON.parse(h.embedFake.embedCalls()[n]!.body ?? '{}') as {
    model: string;
    input: string[];
  };
}

/** 정상 경로 1건을 큐로 처리한다 */
async function runOne(
  h: QaHarness,
  question = QUESTION,
  reportId = seeded.reportId,
): Promise<number> {
  const id = await h.ask(reportId, question);
  await h.drain();
  return id;
}

describe('정상 경로 (ready)', () => {
  it('임베딩 1회·생성 1회: 질문 행·문장·인용·호출 원장·작업이 한 흐름으로 남는다', async () => {
    const spy = generateSpy(genResult(validQaOutput(), { modelUsed: 'qwen3:8b' }));
    const h = createQaHarness({ db, clock, generate: spy.fn });
    const id = await runOne(h);

    // 임베딩: 정확히 1회, 입력은 정규화된 질문 1개, 모델은 OLLAMA_EMBED_MODEL
    expect(h.embedCalls()).toBe(1);
    expect(embedBodyOf(h)).toMatchObject({ model: 'bge-m3', input: [NORMALIZED] });
    // 생성: 정확히 1회
    expect(spy.calls).toHaveLength(1);

    const q = (await questionOf(db, id))!;
    expect(q).toMatchObject({
      status: 'ready',
      question: NORMALIZED,
      errorClass: null,
      provider: 'mock',
      modelRequested: 'mock',
      modelUsed: 'mock', // 응답 모델 이름은 제공자 형식 검사를 거친다 (mock 은 'mock' 만 인정)
      promptVersion: QA_PROMPT_VERSION,
      embedModel: 'bge-m3',
      inputTokens: 123,
      outputTokens: 45,
      stopReason: 'stop',
      droppedStatements: 0,
      droppedCitations: 0,
      contextChunks: seeded.chunkCount,
    });
    expect(q.startedAt).toEqual(clock.now());
    expect(q.completedAt).toEqual(clock.now());
    expect(q.inputChars).toBe(spy.calls[0]!.user.length);

    // 호출 원장: 질문당 정확히 1건, 질문에 연결, succeeded
    const calls = await qaCallsOf(db);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      id: q.llmCallId,
      purpose: 'qa_answer',
      rceptNo: seeded.rceptNo,
      provider: 'mock',
      model: 'mock',
      status: 'succeeded',
      inputTokens: 123,
      outputTokens: 45,
      errorClass: null,
    });

    // 작업은 정상 종료, 다시 돌려도 할 일이 없다
    expect((await qaJobs()).map((j) => j.status)).toEqual(['succeeded']);
    expect(await h.run()).toBe('idle');
    expect(h.embedCalls()).toBe(1);
    expect(spy.calls).toHaveLength(1);
  });

  it('생성 입력: schemaName report_qa, QA 스키마·시스템 프롬프트, 도구 없음, 두 블록(<question> 먼저, <document>)', async () => {
    const spy = generateSpy(genResult(validQaOutput()));
    const h = createQaHarness({ db, clock, generate: spy.fn });
    await runOne(h);
    const input = spy.calls[0]!;
    expect(input).toMatchObject({
      provider: 'mock',
      model: 'mock',
      system: QA_SYSTEM_PROMPT,
      schema: QA_JSON_SCHEMA,
      schemaName: 'report_qa',
      maxOutputTokens: 2000,
      timeoutMs: 300_000,
    });
    expect(input).not.toHaveProperty('tools');
    expect(input.user.startsWith(`<question>\n${NORMALIZED}\n</question>\n<document>\n`)).toBe(
      true,
    );
    expect(input.user.endsWith('</document>')).toBe(true);
    // 시스템 프롬프트에는 질문·문서 본문이 섞이지 않는다
    expect(input.system).not.toContain(NORMALIZED);
  });

  it('llm_call 은 generate 호출 시점에 이미 pending 으로 있고 질문에 연결돼 있다 (P2-13), 응답 뒤 succeeded', async () => {
    let seen: { calls: Array<{ id: number; status: string }>; q: unknown } | null = null;
    const spy = generateSpy(genResult(validQaOutput()), async () => {
      const calls = (await qaCallsOf(db)).map((c) => ({ id: c.id, status: c.status }));
      seen = {
        calls,
        q: (await db.execute(sql`SELECT status, llm_call_id FROM qa_question`)).rows[0],
      };
    });
    const h = createQaHarness({ db, clock, generate: spy.fn });
    const id = await runOne(h);
    const q = (await questionOf(db, id))!;
    expect(seen).not.toBeNull();
    expect(seen!.calls).toEqual([{ id: q.llmCallId, status: 'pending' }]);
    expect(seen!.q).toMatchObject({ status: 'generating' });
    expect(Number((seen!.q as { llm_call_id: string | number }).llm_call_id)).toBe(q.llmCallId);
    expect((await qaCallsOf(db))[0]!.status).toBe('succeeded');
  });

  it('저장된 인용: owner_type qa_answer, rcept_no 는 보고서의 것, 구절은 프롬프트에 들어간 문단의 부분 문자열이고 오프셋이 정확하다 (D6)', async () => {
    const spy = generateSpy(genResult(validQaOutput()));
    const h = createQaHarness({ db, clock, generate: spy.fn });
    const id = await runOne(h);
    const answers = await answersOf(db, id);
    expect(answers.map((a) => [a.seq, a.text])).toEqual([
      [1, '반도체 부문 매출액은 약 35,000억 원이다'],
      [2, '영업이익률은 12.5% 이다'],
    ]);
    const cites = await qaCitationsOf(db);
    expect(cites).toHaveLength(2);
    const paras = await db.select().from(documentParagraph);
    for (const c of cites) {
      expect(c.ownerType).toBe('qa_answer');
      expect(c.rceptNo).toBe(seeded.rceptNo);
      const p = paras.find(
        (x) => x.rceptNo === c.rceptNo && x.fileName === c.fileName && x.paraId === c.paraId,
      )!;
      expect(p).toBeDefined();
      expect(p.text.slice(c.charStart, c.charEnd)).toBe(c.quote);
      // 프롬프트에 그 문단이 들어 있었다
      expect(spy.calls[0]!.user).toContain(p.text);
    }
    expect(cites.map((c) => c.quote)).toEqual([Q_REVENUE, Q_MARGIN]);
    // 문장 ↔ 인용 소유 관계
    expect(cites.map((c) => c.ownerId)).toEqual(answers.map((a) => a.id));
  });

  it('D7: 인용에 없는 숫자("약 35,000억")가 있는 문장만 number_warning, 12.5% ↔ 12.50% 는 경고 없음, 문장은 모두 남는다', async () => {
    const h = createQaHarness({ db, clock, generate: generateSpy(genResult(validQaOutput())).fn });
    const id = await runOne(h);
    const answers = await answersOf(db, id);
    expect(answers.map((a) => a.numberWarning)).toEqual([true, false]);
    const q = (await questionOf(db, id))!;
    expect(q.outputRaw).toMatchObject({ v: 1, validation: { numberWarnings: 1, failure: null } });
  });

  it('D7(ADR-083): 보고서 사업기간(2025.12)이 answer.ts 에서 전달돼 날짜 없는 인용의 "12월 31일" 은 경고가 없고 "12월 30일" 은 경고다', async () => {
    const out = qaJson([
      { text: '2025년 12월 31일 기준 매출액 항목은 1,234이다', quotes: [Q_TABLE] },
      { text: '2025년 12월 30일 기준 매출액 항목은 1,234이다', quotes: [Q_TABLE] },
    ]);
    const h = createQaHarness({ db, clock, generate: generateSpy(genResult(out)).fn });
    const id = await runOne(h);
    const answers = await answersOf(db, id);
    expect(answers.map((a) => a.text)).toEqual([
      '2025년 12월 31일 기준 매출액 항목은 1,234이다',
      '2025년 12월 30일 기준 매출액 항목은 1,234이다',
    ]);
    expect(answers.map((a) => a.numberWarning)).toEqual([false, true]);
    expect((await questionOf(db, id))!.outputRaw).toMatchObject({
      validation: { numberWarnings: 1, failure: null },
    });
  });

  it('output_raw 봉투: 원문 텍스트(65,536자 이내)·검증 요약·검색 통계가 들어 있다 (관리자 진단용)', async () => {
    const out = validQaOutput();
    const h = createQaHarness({ db, clock, generate: generateSpy(genResult(out)).fn });
    const id = await runOne(h);
    const raw = (await questionOf(db, id))!.outputRaw as {
      v: number;
      text: string;
      validation: Record<string, unknown>;
      retrieval: { used: number[]; vector: number; keyword: number; keywords: number };
    };
    expect(raw.v).toBe(1);
    expect(raw.text).toBe(out);
    expect(raw.validation).toEqual({
      droppedCitations: 0,
      droppedStatements: 0,
      numberWarnings: 1,
      failure: null,
    });
    expect(raw.retrieval.vector).toBe(seeded.chunkCount);
    expect(raw.retrieval.keywords).toBeGreaterThan(0);
    expect(raw.retrieval.used).toHaveLength(seeded.chunkCount);
  });

  it('output_raw 의 text 는 65,536자로 잘린다', async () => {
    const huge = `${validQaOutput()}${' '.repeat(70_000)}`;
    const h = createQaHarness({ db, clock, generate: generateSpy(genResult(huge)).fn });
    const id = await runOne(h);
    const raw = (await questionOf(db, id))!.outputRaw as { text: string };
    expect(raw.text.length).toBe(65_536);
  });

  it('mock 제공자(generate 주입 없음): 실제 디스패처로 Q&A 모의 출력을 만들고 검증을 통과한다 (외부 호출 없음)', async () => {
    const h = createQaHarness({ db, clock });
    const id = await runOne(h);
    const q = (await questionOf(db, id))!;
    expect(q.status).toBe('ready');
    const answers = await answersOf(db, id);
    expect(answers.length).toBeGreaterThan(0);
    expect(answers.every((a) => a.text.startsWith('모의 답변'))).toBe(true);
    const cites = await qaCitationsOf(db);
    expect(cites.length).toBe(answers.length);
    // /api/embed 외의 요청은 없다 (FakeFetch 에 다른 경로가 등록돼 있지 않아 나가면 실패한다)
    expect(h.embedFake.calls.every((c) => c.url.endsWith('/api/embed'))).toBe(true);
  });
});

describe('근거 없음·검증 실패·부분 답변', () => {
  it('answerable=false → no_evidence/model_no_evidence: 문장·인용 저장 없음, llm_call 은 succeeded', async () => {
    const h = createQaHarness({
      db,
      clock,
      generate: generateSpy(genResult(qaJson([], false))).fn,
    });
    const id = await runOne(h);
    expect(await questionOf(db, id)).toMatchObject({
      status: 'no_evidence',
      errorClass: 'model_no_evidence',
      droppedStatements: 0,
      droppedCitations: 0,
    });
    expect(await answersOf(db, id)).toHaveLength(0);
    expect(await qaCitationsOf(db)).toHaveLength(0);
    expect((await qaCallsOf(db)).map((c) => c.status)).toEqual(['succeeded']);
  });

  it('모든 인용이 조작이면 no_evidence/no_valid_citations (버린 수 기록), 저장 없음', async () => {
    const out = qaJson([
      { text: '조작 1', quotes: [Q_FABRICATED] },
      { text: '조작 2', quotes: [Q_FABRICATED, '역시 존재하지 않는 구절입니다'] },
    ]);
    const h = createQaHarness({ db, clock, generate: generateSpy(genResult(out)).fn });
    const id = await runOne(h);
    expect(await questionOf(db, id)).toMatchObject({
      status: 'no_evidence',
      errorClass: 'no_valid_citations',
      droppedStatements: 2,
      droppedCitations: 3,
    });
    expect(await answersOf(db, id)).toHaveLength(0);
    expect(await qaCitationsOf(db)).toHaveLength(0);
  });

  it.each([
    ['invalid_json', '죄송하지만 답변할 수 없습니다.', 'stop'],
    ['schema_mismatch', JSON.stringify({ bullets: [] }), 'stop'],
    ['refusal', qaJson([{ text: '가', quotes: [Q_REVENUE] }]), 'refusal'],
    [
      'statement_count',
      qaJson(Array.from({ length: 6 }, (_, i) => ({ text: `문장 ${i}`, quotes: [Q_REVENUE] }))),
      'stop',
    ],
    ['citation_count', qaJson([{ text: '가', quotes: [] }]), 'stop'],
    ['statement_length', qaJson([{ text: '가'.repeat(301), quotes: [Q_REVENUE] }]), 'stop'],
  ])(
    '구조 위반 %s → validation_failed: 저장 없음, 호출은 succeeded (응답은 받았다)',
    async (code, out, stop) => {
      const h = createQaHarness({
        db,
        clock,
        generate: generateSpy(genResult(out, { stopReason: stop })).fn,
      });
      const id = await runOne(h);
      expect(await questionOf(db, id)).toMatchObject({
        status: 'validation_failed',
        errorClass: code,
      });
      expect(await answersOf(db, id)).toHaveLength(0);
      expect(await qaCitationsOf(db)).toHaveLength(0);
      expect((await qaCallsOf(db)).map((c) => c.status)).toEqual(['succeeded']);
      expect((await qaJobsStatus()).join()).toBe('succeeded');
    },
  );

  it('부분 답변: 조작 인용 1개·조작 문장 1개를 버리고 나머지는 ready (dropped 수 기록)', async () => {
    const out = qaJson([
      { text: '매출액은 35,000,016,135원이다', quotes: [Q_REVENUE, Q_FABRICATED] },
      { text: '조작된 문장', quotes: [Q_FABRICATED] },
      { text: '표 행', quotes: [Q_TABLE] },
    ]);
    const h = createQaHarness({ db, clock, generate: generateSpy(genResult(out)).fn });
    const id = await runOne(h);
    expect(await questionOf(db, id)).toMatchObject({
      status: 'ready',
      errorClass: null,
      droppedStatements: 1,
      droppedCitations: 2,
    });
    const answers = await answersOf(db, id);
    expect(answers.map((a) => [a.seq, a.text])).toEqual([
      [1, '매출액은 35,000,016,135원이다'],
      [2, '표 행'],
    ]);
    expect(await qaCitationsOf(db)).toHaveLength(2);
  });
});

async function qaJobsStatus() {
  return (await db.select().from(jobs).where(eq(jobs.queue, 'qa.answer'))).map((j) => j.status);
}

describe('일일 상한 (M3-5)', () => {
  it('오늘 qa_answer 호출 수 ≥ 상한이면 사전 확인으로 cap_exceeded: 임베딩 0회, 생성 0회, llm_call 삽입 0, 재시도 없음', async () => {
    await seedLlmCalls(db, clock, 2, 'qa_answer');
    const spy = generateSpy(genResult(validQaOutput()));
    const h = createQaHarness({ db, clock, generate: spy.fn, cfg: { dailyCap: 2 } });
    const id = await runOne(h);
    expect(await questionOf(db, id)).toMatchObject({
      status: 'cap_exceeded',
      errorClass: null,
      provider: 'mock',
      modelRequested: 'mock',
      llmCallId: null,
    });
    expect((await questionOf(db, id))!.completedAt).toEqual(clock.now());
    expect(h.embedCalls()).toBe(0);
    expect(spy.calls).toHaveLength(0);
    expect(await qaCallsOf(db)).toHaveLength(2);
    // 큐 재시도·다음 날 자동 재등록 없음
    expect(await qaJobsStatus()).toEqual(['succeeded']);
    clock.advance(26 * 3_600_000);
    expect(await h.run()).toBe('idle');
    expect((await questionOf(db, id))!.status).toBe('cap_exceeded');
  });

  it('상한 0 이면 모든 질문이 cap_exceeded 다 (QA_DAILY_CAP=0)', async () => {
    const spy = generateSpy(genResult(validQaOutput()));
    const h = createQaHarness({ db, clock, generate: spy.fn, cfg: { dailyCap: 0 } });
    const id = await runOne(h);
    expect((await questionOf(db, id))!.status).toBe('cap_exceeded');
    expect(h.embedCalls()).toBe(0);
    expect(spy.calls).toHaveLength(0);
  });

  it('상한 − 1 건이면 한 건은 통과하고 그 뒤 질문은 cap_exceeded 다', async () => {
    await seedLlmCalls(db, clock, 1, 'qa_answer');
    const spy = generateSpy(genResult(validQaOutput()));
    const h = createQaHarness({ db, clock, generate: spy.fn, cfg: { dailyCap: 2 } });
    const a = await runOne(h);
    const b = await runOne(h, '다른 질문입니다 영업이익률은?');
    expect((await questionOf(db, a))!.status).toBe('ready');
    expect((await questionOf(db, b))!.status).toBe('cap_exceeded');
    expect(spy.calls).toHaveLength(1);
    expect(h.embedCalls()).toBe(1);
    expect(await qaCallsOf(db)).toHaveLength(2);
  });

  it('호출이 어제(KST) 날짜면 오늘 상한에 세지 않는다', async () => {
    await seedLlmCalls(db, clock, 2, 'qa_answer');
    clock.advance(24 * 3_600_000);
    const h = createQaHarness({
      db,
      clock,
      generate: generateSpy(genResult(validQaOutput())).fn,
      cfg: { dailyCap: 2 },
    });
    const id = await runOne(h);
    expect((await questionOf(db, id))!.status).toBe('ready');
  });

  it('잠금 재확인: 사전 확인을 통과한 뒤(임베딩 중) 다른 호출이 상한을 채우면 예약 트랜잭션에서 cap_exceeded, 생성 0회·llm_call 추가 0', async () => {
    const spy = generateSpy(genResult(validQaOutput()));
    const embedFake = createEmbedFake();
    const h = createQaHarness({
      db,
      clock,
      generate: spy.fn,
      embedFake,
      cfg: { dailyCap: 1 },
      embed: async (deps, inputs) => {
        // 임베딩이 진행되는 사이 다른 프로세스가 호출을 1건 예약했다
        await seedLlmCalls(db, clock, 1, 'qa_answer', { status: 'pending' });
        return {
          vectors: inputs.map(() => embedBody(['x']).embeddings[0]!),
          promptEvalCount: null,
        };
      },
    });
    const id = await runOne(h);
    expect(await questionOf(db, id)).toMatchObject({
      status: 'cap_exceeded',
      errorClass: null,
      llmCallId: null,
    });
    expect(spy.calls).toHaveLength(0);
    expect(await qaCallsOf(db)).toHaveLength(1); // 끼어든 1건뿐 (이 질문은 삽입하지 않았다)
  });

  it('요약 호출(filing_summary)은 Q&A 상한에 세지 않는다 (요약 상한과 독립)', async () => {
    await seedLlmCalls(db, clock, 5, 'filing_summary');
    const h = createQaHarness({
      db,
      clock,
      generate: generateSpy(genResult(validQaOutput())).fn,
      cfg: { dailyCap: 1 },
    });
    const id = await runOne(h);
    expect((await questionOf(db, id))!.status).toBe('ready');
    expect((await allCallsOf(db)).filter((c) => c.purpose === 'qa_answer')).toHaveLength(1);
  });

  it('반대 방향: qa_answer 호출은 요약 상한(LLM_DAILY_CAP)에 세지 않는다 — 요약 파이프라인이 그대로 ready 가 된다', async () => {
    await seedLlmCalls(db, clock, 5, 'qa_answer');
    const spy = generateSpy(genResult(summaryValidOutput()));
    const p = createPipeline({ db, clock, generate: spy.fn, summary: { dailyCap: 2 } });
    const a = await seedSummaryAlert(db, clock);
    await p.drain('dart');
    await p.drain('llm');
    expect(spy.calls).toHaveLength(1);
    expect((await summaryOf(db, a.rceptNo))!.status).toBe('ready');
    // 요약 호출 1건 + 시드한 qa_answer 5건
    expect((await allCallsOf(db)).map((c) => c.purpose).sort()).toEqual([
      'filing_summary',
      'qa_answer',
      'qa_answer',
      'qa_answer',
      'qa_answer',
      'qa_answer',
    ]);
  });
});

describe('제공자·설정·보고서 상태 (임베딩·호출 없음)', () => {
  async function expectNothingCalled(h: QaHarness, spy: ReturnType<typeof generateSpy>) {
    expect(h.embedCalls()).toBe(0);
    expect(spy.calls).toHaveLength(0);
    expect(await qaCallsOf(db)).toHaveLength(0);
  }

  it('생성 시점의 제공자가 none(DB 설정)이면 failed/llm_disabled: 임베딩·호출·llm_call 모두 0', async () => {
    const spy = generateSpy(genResult(validQaOutput()));
    const h = createQaHarness({ db, clock, generate: spy.fn });
    const id = await h.ask(seeded.reportId, QUESTION);
    // 질문 등록 뒤 관리자가 제공자를 끈다
    await upsertActiveProvider(db, 'none', clock.now());
    await h.drain();
    expect(await questionOf(db, id)).toMatchObject({
      status: 'failed',
      errorClass: 'llm_disabled',
      provider: null,
    });
    expect((await questionOf(db, id))!.completedAt).toEqual(clock.now());
    await expectNothingCalled(h, spy);
    expect(await qaJobsStatus()).toEqual(['succeeded']);
  });

  it('env 제공자가 none 이어도 마찬가지다 (DB 설정 없음)', async () => {
    const spy = generateSpy(genResult(validQaOutput()));
    const h = createQaHarness({ db, clock, generate: spy.fn });
    const id = await h.ask(seeded.reportId, QUESTION);
    expect(await h.runDirect(id, { cfg: { envProvider: 'none' } })).toBe('disabled');
    expect((await questionOf(db, id))!.errorClass).toBe('llm_disabled');
    await expectNothingCalled(h, spy);
  });

  it('모델·키 결정 실패(anthropic 키 없음)는 failed/missing_key: llm_call 도 임베딩도 없다', async () => {
    const spy = generateSpy(genResult(validQaOutput()));
    const h = createQaHarness({ db, clock, generate: spy.fn });
    const id = await h.ask(seeded.reportId, QUESTION);
    await upsertActiveProvider(db, 'anthropic', clock.now());
    await h.drain();
    expect(await questionOf(db, id)).toMatchObject({
      status: 'failed',
      errorClass: 'missing_key',
      provider: 'anthropic',
    });
    await expectNothingCalled(h, spy);
  });

  it('모델이 정해지지 않은 ollama 는 failed/missing_model', async () => {
    const spy = generateSpy(genResult(validQaOutput()));
    const h = createQaHarness({ db, clock, generate: spy.fn });
    const id = await h.ask(seeded.reportId, QUESTION);
    await upsertActiveProvider(db, 'ollama', clock.now());
    await h.drain();
    expect(await questionOf(db, id)).toMatchObject({
      status: 'failed',
      errorClass: 'missing_model',
    });
    await expectNothingCalled(h, spy);
  });

  it('DB 에 ollama 모델이 있으면 그 모델로 호출하고 num_ctx 는 요약과 같은 값을 쓴다', async () => {
    await upsertActiveProvider(db, 'ollama', clock.now());
    await setProviderModel(db, 'ollama', 'qwen3:8b', clock.now());
    const spy = generateSpy(genResult(validQaOutput(), { modelUsed: 'qwen3:8b' }));
    const h = createQaHarness({ db, clock, generate: spy.fn, cfg: { ollamaNumCtx: 8192 } });
    const id = await runOne(h);
    expect(spy.calls[0]).toMatchObject({
      provider: 'ollama',
      model: 'qwen3:8b',
      apiKey: null,
      ollamaNumCtx: 8192,
    });
    expect(await questionOf(db, id)).toMatchObject({
      status: 'ready',
      provider: 'ollama',
      modelRequested: 'qwen3:8b',
      modelUsed: 'qwen3:8b',
    });
  });

  it('Ollama 는 입력 예산을 min(LLM_MAX_INPUT_CHARS, num_ctx − 출력 토큰 − 1024) 글자로 줄여 발췌를 덜 넣는다 (다른 제공자는 줄이지 않는다)', async () => {
    const paragraphs = Array.from({ length: 12 }, (_, i) => ({
      text: `문단 ${i} ${'가나다라마바사 '.repeat(100)}끝.`,
    }));
    const cur = await seedQaReport(db, clock, {
      rceptNo: '20260312000003',
      fiscalPeriod: '2023.12',
      files: [{ fileName: 'm.xml', paragraphs }],
    });
    const spy = generateSpy(genResult(qaJson([], false)));
    const h = createQaHarness({
      db,
      clock,
      generate: spy.fn,
      cfg: { ollamaNumCtx: 4096, maxOutputTokens: 1000, maxInputChars: 30_000 },
    });
    const excerptsOf = (user: string) => (user.match(/# 발췌 /g) ?? []).length;
    // mock(env): 입력 예산은 LLM_MAX_INPUT_CHARS 와 12,000 자 발췌 상한뿐이다 → 12개 모두
    await runOne(h, '문단 가나다라마바사 끝', cur.reportId);
    expect(excerptsOf(spy.calls[0]!.user)).toBe(12);
    // ollama(DB): num_ctx 4096 − 출력 1000 − 1024 = 2072 글자 안으로
    await upsertActiveProvider(db, 'ollama', clock.now());
    await setProviderModel(db, 'ollama', 'qwen3:8b', clock.now());
    await runOne(h, '문단 가나다라마바사 끝', cur.reportId);
    const user = spy.calls[1]!.user;
    expect(user.length).toBeLessThanOrEqual(4096 - 1000 - 1024);
    expect(excerptsOf(user)).toBeGreaterThanOrEqual(1);
    expect(excerptsOf(user)).toBeLessThan(12);
  });

  it.each([
    [
      '대체됨(is_current=false)',
      async () => db.update(report).set({ isCurrent: false, supersededAt: clock.now() }),
    ],
    ['재색인 대기(queued)', async () => db.update(report).set({ indexStatus: 'queued' })],
    ['색인 중(indexing)', async () => db.update(report).set({ indexStatus: 'indexing' })],
    [
      '색인 실패(failed)',
      async () => db.update(report).set({ indexStatus: 'failed', errorCode: 'index_interrupted' }),
    ],
    ['임베딩 모델 불일치', async () => db.update(report).set({ embedModel: 'other-embed' })],
  ])(
    '질문 뒤 보고서가 %s 로 바뀌면 failed/report_not_ready: 임베딩 0회·호출 0회 (M3-17)',
    async (_n, mutate) => {
      const spy = generateSpy(genResult(validQaOutput()));
      const h = createQaHarness({ db, clock, generate: spy.fn });
      const id = await h.ask(seeded.reportId, QUESTION);
      await mutate();
      await h.drain();
      expect(await questionOf(db, id)).toMatchObject({
        status: 'failed',
        errorClass: 'report_not_ready',
      });
      await expectNothingCalled(h, spy);
    },
  );

  it('임베딩 모델 설정이 바뀐 워커(embedModel 다름)도 같은 이유로 거부한다', async () => {
    const spy = generateSpy(genResult(validQaOutput()));
    const h = createQaHarness({ db, clock, generate: spy.fn, cfg: { embedModel: 'bge-m3-v2' } });
    const id = await h.ask(seeded.reportId, QUESTION);
    await h.drain();
    expect((await questionOf(db, id))!.errorClass).toBe('report_not_ready');
    await expectNothingCalled(h, spy);
  });

  it('검색 결과가 비면(청크 임베딩 모델이 report 와 다르고 키워드도 맞지 않음) failed/report_not_ready, 임베딩은 1회 썼지만 호출 0', async () => {
    await db.execute(sql`UPDATE report_chunk SET embedding_model = 'zzz'`);
    const spy = generateSpy(genResult(validQaOutput()));
    const h = createQaHarness({ db, clock, generate: spy.fn });
    // 본문과 겹치는 키워드가 없는 질문 → 키워드 다리도 비어 있다
    const id = await runOne(h, 'zzqxv wwvvk');
    expect(await questionOf(db, id)).toMatchObject({
      status: 'failed',
      errorClass: 'report_not_ready',
    });
    expect(h.embedCalls()).toBe(1);
    expect(spy.calls).toHaveLength(0);
    expect(await qaCallsOf(db)).toHaveLength(0);
  });
});

describe('임베딩 실패 (M3-9): llm_call·생성 없음', () => {
  const embedCases: Array<[string, Parameters<typeof createEmbedFake>[0], string]> = [
    [
      '404 (모델 없음)',
      () => jsonResponse({ error: 'model not found' }, { status: 404 }),
      'embedding_model_missing',
    ],
    ['연결 거부 (ECONNREFUSED)', () => connRefused(), 'embedding_unavailable'],
    ['500', () => jsonResponse({ error: 'boom' }, { status: 500 }), 'embedding_unavailable'],
    [
      '차원 불일치',
      (_n, inputs) => jsonResponse(embedBody(inputs, { dims: 10 })),
      'embedding_invalid_response',
    ],
    ['벡터 수 불일치', () => jsonResponse({ embeddings: [] }), 'embedding_invalid_response'],
    ['JSON 아님', () => new Response('<html>', { status: 200 }), 'embedding_invalid_response'],
  ];
  it.each(embedCases)('%s → failed/%s', async (_name, respond, code) => {
    const spy = generateSpy(genResult(validQaOutput()));
    const h = createQaHarness({ db, clock, generate: spy.fn, embedFake: createEmbedFake(respond) });
    const id = await runOne(h);
    expect(await questionOf(db, id)).toMatchObject({
      status: 'failed',
      errorClass: code,
      embedModel: 'bge-m3',
      llmCallId: null,
    });
    expect((await questionOf(db, id))!.completedAt).toEqual(clock.now());
    expect(spy.calls).toHaveLength(0);
    expect(await qaCallsOf(db)).toHaveLength(0);
    expect(await answersOf(db, id)).toHaveLength(0);
    // 재시도 없음: 임베딩 요청은 1회, 작업은 정상 종료, 다시 돌려도 idle
    expect(h.embedCalls()).toBe(1);
    expect(await qaJobsStatus()).toEqual(['succeeded']);
    expect(await h.run()).toBe('idle');
  });

  it('임베딩 서버가 응답하지 않아 시간 제한에 걸리면 embedding_unavailable (주입 embed 가 TimeoutError)', async () => {
    const spy = generateSpy(genResult(validQaOutput()));
    const h = createQaHarness({
      db,
      clock,
      generate: spy.fn,
      embed: async () => {
        throw Object.assign(new Error('The operation timed out.'), { name: 'TimeoutError' });
      },
    });
    const id = await runOne(h);
    expect((await questionOf(db, id))!.errorClass).toBe('embedding_unavailable');
    expect(spy.calls).toHaveLength(0);
  });
});

describe('제공자 호출 실패 (M3-8): 재시도 없음', () => {
  it.each([
    [
      '네트워크 오류',
      Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }),
      'network_error',
    ],
    [
      '시간 제한',
      Object.assign(new Error('The operation timed out.'), { name: 'TimeoutError' }),
      'timeout',
    ],
    ['알 수 없는 오류', new Error('boom'), 'internal_error'],
  ])('%s → 질문 failed/%s, llm_call failed/%s, generate 는 정확히 1회', async (_n, err, code) => {
    const spy = generateSpy(err);
    const h = createQaHarness({ db, clock, generate: spy.fn });
    const id = await runOne(h);
    const q = (await questionOf(db, id))!;
    expect(q).toMatchObject({ status: 'failed', errorClass: code });
    expect(q.completedAt).toEqual(clock.now());
    const calls = await qaCallsOf(db);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ id: q.llmCallId, status: 'failed', errorClass: code });
    expect(await answersOf(db, id)).toHaveLength(0);
    expect(spy.calls).toHaveLength(1);
    // 큐 재시도·재실행 없음
    expect(await qaJobsStatus()).toEqual(['succeeded']);
    expect(await h.run()).toBe('idle');
    clock.advance(3_600_000);
    expect(await h.run()).toBe('idle');
    expect(spy.calls).toHaveLength(1);
    expect(h.embedCalls()).toBe(1);
  });
});

describe('작업 취소 (aborted)', () => {
  it('생성 중 취소: 질문 failed/aborted, llm_call failed/aborted, 고정 메시지 오류를 던진다', async () => {
    const ac = new AbortController();
    const h = createQaHarness({
      db,
      clock,
      generate: async (input) => {
        queueMicrotask(() => ac.abort());
        return neverResolvingGenerate().fn(input);
      },
    });
    const id = await h.ask(seeded.reportId, QUESTION);
    await expect(h.runDirect(id, { signal: ac.signal })).rejects.toThrow(LLM_JOB_ABORTED_MESSAGE);
    const q = (await questionOf(db, id))!;
    expect(q).toMatchObject({ status: 'failed', errorClass: 'aborted' });
    expect((await qaCallsOf(db))[0]).toMatchObject({ status: 'failed', errorClass: 'aborted' });
  });

  it('임베딩 중 취소: 질문 failed/aborted, llm_call 없음, 고정 메시지 오류를 던진다', async () => {
    const ac = new AbortController();
    const spy = generateSpy(genResult(validQaOutput()));
    const h = createQaHarness({
      db,
      clock,
      generate: spy.fn,
      embed: async () => {
        ac.abort();
        throw new DOMException('aborted', 'AbortError');
      },
    });
    const id = await h.ask(seeded.reportId, QUESTION);
    await expect(h.runDirect(id, { signal: ac.signal })).rejects.toThrow(LLM_JOB_ABORTED_MESSAGE);
    expect(await questionOf(db, id)).toMatchObject({ status: 'failed', errorClass: 'aborted' });
    expect(await qaCallsOf(db)).toHaveLength(0);
    expect(spy.calls).toHaveLength(0);
  });
});

describe('재실행·삭제·경합 (외부 호출 0)', () => {
  it('이미 처리된 질문을 다시 실행하면 skipped: 임베딩·생성 추가 0회, 행 변화 없음', async () => {
    const spy = generateSpy(genResult(validQaOutput()));
    const h = createQaHarness({ db, clock, generate: spy.fn });
    const id = await runOne(h);
    const before = await questionOf(db, id);
    expect(await h.runDirect(id)).toBe('skipped');
    expect(await h.runDirect(id)).toBe('skipped');
    expect(h.embedCalls()).toBe(1);
    expect(spy.calls).toHaveLength(1);
    expect(await questionOf(db, id)).toEqual(before);
    expect(await qaCallsOf(db)).toHaveLength(1);
  });

  it('queued 질문을 삭제하면 작업은 클레임할 행이 없어 외부 호출 없이 정상 종료한다 (M3-13)', async () => {
    const spy = generateSpy(genResult(validQaOutput()));
    const h = createQaHarness({ db, clock, generate: spy.fn });
    const id = await h.ask(seeded.reportId, QUESTION);
    expect(await deleteQaQuestion(db, clock.now(), 'admin', id)).toEqual({ kind: 'deleted' });
    expect(await h.run()).toBe('processed');
    expect(await qaJobsStatus()).toEqual(['succeeded']);
    expect(h.embedCalls()).toBe(0);
    expect(spy.calls).toHaveLength(0);
    expect(await qaCallsOf(db)).toHaveLength(0);
    expect(h.captured.records.some((r) => r.msg === 'qa.skip' && r.questionId === id)).toBe(true);
  });

  it('존재하지 않는 질문 ID 도 skipped 다', async () => {
    const h = createQaHarness({ db, clock, generate: generateSpy(genResult('x')).fn });
    expect(await h.runDirect(999_999)).toBe('skipped');
    expect(h.embedCalls()).toBe(0);
  });

  it('스윕이 처리 중 질문을 lease_expired 로 정리한 뒤 응답이 오면 저장하지 않는다 (persist_skipped), 호출 원장은 failed 로 남는다', async () => {
    const h0 = createQaHarness({ db, clock });
    const id = await h0.ask(seeded.reportId, QUESTION);
    const spy = generateSpy(genResult(validQaOutput()), async () => {
      // 워커가 멈춘 것처럼 작업이 죽고 스케줄러 tick 의 스윕이 돈다
      await db.update(jobs).set({ status: 'dead' }).where(eq(jobs.queue, 'qa.answer'));
      expect(await sweepQaQuestions(db, clock.now())).toEqual({
        leaseExpired: 1,
        queuedExpired: 0,
      });
    });
    const h = createQaHarness({ db, clock, generate: spy.fn });
    expect(await h.runDirect(id)).toBe('persist_skipped');
    const q = (await questionOf(db, id))!;
    expect(q).toMatchObject({ status: 'failed', errorClass: 'lease_expired' });
    expect(await answersOf(db, id)).toHaveLength(0);
    expect(await qaCitationsOf(db)).toHaveLength(0);
    // 스윕이 먼저 failed 로 바꿨으므로 pending 조건부 UPDATE 는 아무것도 바꾸지 않는다
    expect((await qaCallsOf(db))[0]).toMatchObject({
      status: 'failed',
      errorClass: 'lease_expired',
    });
    expect(spy.calls).toHaveLength(1);
  });

  it('예약 직전에 질문이 사라지면(claim_lost) llm_call 은 롤백되고 생성은 호출되지 않는다', async () => {
    const spy = generateSpy(genResult(validQaOutput()));
    const h = createQaHarness({
      db,
      clock,
      generate: spy.fn,
      embed: async (_deps, inputs) => {
        // 임베딩 도중 질문 행이 사라졌다 (예: 삭제와 경합)
        await db.execute(sql`DELETE FROM qa_question`);
        return {
          vectors: inputs.map(() => embedBody(['x']).embeddings[0]!),
          promptEvalCount: null,
        };
      },
    });
    const id = await h.ask(seeded.reportId, QUESTION);
    expect(await h.runDirect(id)).toBe('claim_lost');
    expect(spy.calls).toHaveLength(0);
    expect(await qaCallsOf(db)).toHaveLength(0);
  });

  it('예약 뒤 응답 전에 질문이 지워지면(generating 은 API 로 못 지우지만 직접 삭제) 저장 트랜잭션이 안전하게 건너뛴다', async () => {
    const spy = generateSpy(genResult(validQaOutput()), async () => {
      await db.execute(sql`DELETE FROM qa_question`);
    });
    const h = createQaHarness({ db, clock, generate: spy.fn });
    const id = await h.ask(seeded.reportId, QUESTION);
    // llm_call.id 를 참조하는 FK 가 없어졌으므로 원장은 남는다
    expect(await h.runDirect(id)).toBe('persist_skipped');
    expect(await qaCitationsOf(db)).toHaveLength(0);
    expect(await countRows(db, 'qa_answer')).toBe(0);
  });
});

describe('질문 처리 순서와 우선순위', () => {
  it('한 번에 한 질문만 처리하고 처리 후 다음 질문을 받을 수 있다 (대기 1건 규칙)', async () => {
    const spy = generateSpy(genResult(validQaOutput()));
    const h = createQaHarness({ db, clock, generate: spy.fn });
    const a = await runOne(h);
    const b = await runOne(h, '영업이익률은 얼마인가요?');
    expect((await questionOf(db, a))!.status).toBe('ready');
    expect((await questionOf(db, b))!.status).toBe('ready');
    expect(spy.calls).toHaveLength(2);
    expect(h.embedCalls()).toBe(2);
    expect(embedInputsOf(h.embedFake.embedCalls()[1]!)).toEqual(['영업이익률은 얼마인가요?']);
    expect(await qaCallsOf(db)).toHaveLength(2);
  });
});

describe('로그·last_error·감사 기록 위생 (M3-10)', () => {
  const SENT_Q = 'SENTINELQ9f3a';
  const SENT_P = 'SENTINELP77c1';
  const SENT_A = 'SENTINELA5d2e';

  async function seedSentinelReport() {
    return seedQaReport(db, clock, {
      rceptNo: '20260320000009',
      fiscalPeriod: '2022.12',
      files: [
        {
          fileName: 'm.xml',
          paragraphs: [{ text: `본문 ${SENT_P} 에 매출액 관한 내용이 있습니다 입니다.` }],
        },
      ],
    });
  }
  const sensitiveRe = new RegExp(`${SENT_Q}|${SENT_P}|${SENT_A}`);

  it('성공 경로: 질문·문단·답변 본문과 URL 이 로그·jobs.last_error·감사 기록 어디에도 없다', async () => {
    const rep = await seedSentinelReport();
    const out = qaJson([
      { text: `${SENT_A} 매출액 설명`, quotes: [`본문 ${SENT_P} 에 매출액 관한 내용이`] },
    ]);
    const h = createQaHarness({ db, clock, generate: generateSpy(genResult(out)).fn });
    const id = await runOne(h, `${SENT_Q} 매출액은 무엇인가요?`, rep.reportId);
    expect((await questionOf(db, id))!.status).toBe('ready');
    const logs = h.captured.text();
    expect(logs).not.toMatch(sensitiveRe);
    expect(logs).not.toMatch(/https?:|ollama\.test/i);
    const js = await db.select().from(jobs);
    expect(js.every((j) => j.lastError === null)).toBe(true);
    const audit = JSON.stringify(await db.select().from(adminAuditLog));
    expect(audit).not.toMatch(sensitiveRe);
    // 감사 기록은 ID 와 rcept_no 뿐이다
    expect(await db.select().from(adminAuditLog)).toMatchObject([
      { action: 'qa.ask', target: rep.rceptNo, detail: { questionId: id, reportId: rep.reportId } },
    ]);
    // 로그에는 ID·건수·시간만 있다
    const fin = h.captured.records.find((r) => r.msg === 'qa.finished')!;
    expect(fin).toMatchObject({ questionId: id, status: 'ready', statements: 1 });
  });

  it('실패 경로(제공자 오류·임베딩 오류·상한): 고정 코드만 저장되고 질문·문단 본문과 URL 은 로그에 없다', async () => {
    const rep = await seedSentinelReport();
    // 제공자 오류
    const h1 = createQaHarness({
      db,
      clock,
      generate: generateSpy(
        Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }),
      ).fn,
    });
    const a = await runOne(h1, `${SENT_Q} 매출액은 무엇인가요?`, rep.reportId);
    expect((await questionOf(db, a))!.errorClass).toBe('network_error');
    // 임베딩 오류 (서버 응답 본문에 질문이 되풀이돼도 저장·로그되지 않는다)
    const h2 = createQaHarness({
      db,
      clock,
      generate: generateSpy(genResult(validQaOutput())).fn,
      embedFake: createEmbedFake((_n, inputs) =>
        jsonResponse({ error: `bad input ${inputs[0]} http://secret.example/x` }, { status: 500 }),
      ),
    });
    const b = await runOne(h2, `${SENT_Q} 매출액은 무엇인가요?`, rep.reportId);
    expect((await questionOf(db, b))!.errorClass).toBe('embedding_unavailable');
    // 상한
    await seedLlmCalls(db, clock, 1, 'qa_answer');
    const h3 = createQaHarness({
      db,
      clock,
      generate: generateSpy(genResult(validQaOutput())).fn,
      cfg: { dailyCap: 1 },
    });
    const c = await runOne(h3, `${SENT_Q} 매출액은 무엇인가요?`, rep.reportId);
    expect((await questionOf(db, c))!.status).toBe('cap_exceeded');

    for (const h of [h1, h2, h3]) {
      const logs = h.captured.text();
      expect(logs).not.toMatch(sensitiveRe);
      expect(logs).not.toContain('secret.example');
      expect(logs).not.toContain(SENT_Q);
    }
    const js = await db.select().from(jobs);
    expect(js.every((j) => j.lastError === null)).toBe(true);
    const dump = JSON.stringify(await db.select().from(adminAuditLog));
    expect(dump).not.toMatch(sensitiveRe);
    // 저장된 오류 코드는 모두 고정 어휘다
    const classes = (await db.execute(sql`SELECT error_class FROM qa_question`)).rows.map(
      (r) => (r as { error_class: string | null }).error_class,
    );
    for (const c2 of classes) expect(c2 === null || /^[a-z_]+$/.test(c2)).toBe(true);
  });
});

// --- 수정 사이클 1: 예산 부족 코드, 저장 전 문자열 정리, 저장 실패 위생 ---------------------------------

describe('context_budget_too_small (M3-17, 코드 F1)', () => {
  /** Ollama(DB 설정)로 바꾼다 — 입력 예산이 num_ctx·출력 토큰으로 줄어드는 유일한 제공자다 */
  async function useOllama() {
    await upsertActiveProvider(db, 'ollama', clock.now());
    await setProviderModel(db, 'ollama', 'qwen3:8b', clock.now());
  }

  it.each([
    [
      'num_ctx 4096 − 출력 2000 − 1024 = 1072 글자에서 질문 블록·여유를 빼면 1,000 미만',
      4096,
      2000,
    ],
    ['num_ctx 가 출력 토큰보다 작아 예산 0', 1500, 2000],
  ])(
    '%s → failed/context_budget_too_small: 임베딩 0회·생성 0회·llm_call 0행, report_not_ready 와 구분된다',
    async (_n, ollamaNumCtx, maxOutputTokens) => {
      await useOllama();
      const spy = generateSpy(genResult(validQaOutput()));
      const h = createQaHarness({
        db,
        clock,
        generate: spy.fn,
        cfg: { ollamaNumCtx, maxOutputTokens },
      });
      const id = await runOne(h);
      const q = (await questionOf(db, id))!;
      expect(q).toMatchObject({
        status: 'failed',
        errorClass: 'context_budget_too_small',
        provider: 'ollama',
        modelRequested: 'qwen3:8b',
      });
      expect(q.completedAt).toEqual(clock.now());
      expect(q.llmCallId).toBeNull();
      expect(h.embedCalls()).toBe(0);
      expect(spy.calls).toHaveLength(0);
      expect(await qaCallsOf(db)).toHaveLength(0);
      expect(await allCallsOf(db)).toHaveLength(0);
      expect(await answersOf(db, id)).toHaveLength(0);
      // 작업은 정상 종료 (재시도·재실행 없음)
      expect((await qaJobs()).map((j) => j.status)).toEqual(['succeeded']);
      expect(await h.run()).toBe('idle');
      // 로그에는 숫자 설정값만 (질문·본문 없음)
      const rec = h.captured.records.find((r) => r.msg === 'qa.context_budget_too_small')!;
      expect(rec).toMatchObject({ questionId: id, provider: 'ollama', minBudget: 1000 });
      expect(Number(rec.budget)).toBeLessThan(1000);
      expect(h.captured.text()).not.toContain('반도체');
    },
  );

  it('보고서가 준비되지 않은 경우(report_not_ready)와 코드가 다르다: 예산이 충분하면 종전대로 report_not_ready', async () => {
    await useOllama();
    const spy = generateSpy(genResult(validQaOutput()));
    const h = createQaHarness({ db, clock, generate: spy.fn }); // 기본 num_ctx 32768 → 예산 충분
    const id = await h.ask(seeded.reportId, QUESTION);
    await db.update(report).set({ indexStatus: 'queued' });
    await h.drain();
    expect((await questionOf(db, id))!.errorClass).toBe('report_not_ready');
  });

  it('예산이 경계(1,000자) 이상이면 발췌 검색을 진행해 호출까지 간다', async () => {
    await useOllama();
    // 최대 입력 글자를 직접 조절: maxInputChars 로 예산을 맞춘다 (질문 블록·256·래퍼를 더한 값)
    const spy = generateSpy(genResult(qaJson([], false)));
    const h = createQaHarness({
      db,
      clock,
      generate: spy.fn,
      cfg: { ollamaNumCtx: 32_768, maxOutputTokens: 2000, maxInputChars: 4000 },
    });
    const id = await runOne(h);
    expect((await questionOf(db, id))!.errorClass).not.toBe('context_budget_too_small');
    expect(spy.calls).toHaveLength(1);
  });

  it('mock 등 Ollama 가 아닌 제공자는 num_ctx 가 작아도 예산에 영향이 없다', async () => {
    const h = createQaHarness({
      db,
      clock,
      generate: generateSpy(genResult(validQaOutput())).fn,
      cfg: { ollamaNumCtx: 1500, maxOutputTokens: 2000 },
    });
    const id = await runOne(h);
    expect((await questionOf(db, id))!.status).toBe('ready');
  });
});

describe('context_budget_too_small 검색 뒤 경로 (코드 R2-2)', () => {
  // 발췌 블록이 모두 예산보다 큰 중간 크기 예산: 사전 확인(1,000자)은 통과하지만 채워 넣을 블록이 없다
  const BIG = '가'.repeat(1500);
  // beforeEach 가 같은 회사·기간의 현재 보고서를 이미 만들었으므로 비우고 다시 시드한다
  const bigReport = async () => {
    await truncateAll(db);
    return seedQaReport(db, clock, {
      files: [
        {
          fileName: 'big.xml',
          paragraphs: [0, 1, 2].map((i) => ({ text: `큰 문단 ${i} 반도체 ${BIG}` })),
        },
      ],
    });
  };

  it('예산이 1,000자 이상이어도 모든 블록이 크면 failed/context_budget_too_small: 임베딩 1회·생성 0회·llm_call 0행·embed_model 기록', async () => {
    const big = await bigReport();
    const spy = generateSpy(genResult(validQaOutput()));
    const h = createQaHarness({ db, clock, generate: spy.fn, cfg: { maxInputChars: 1600 } });
    const id = await runOne(h, QUESTION, big.reportId);
    const q = (await questionOf(db, id))!;
    expect(q).toMatchObject({
      status: 'failed',
      errorClass: 'context_budget_too_small',
      embedModel: 'bge-m3',
    });
    expect(q.completedAt).toEqual(clock.now());
    expect(q.llmCallId).toBeNull();
    expect(h.embedCalls()).toBe(1);
    expect(spy.calls).toHaveLength(0);
    expect(await qaCallsOf(db)).toHaveLength(0);
    expect(await allCallsOf(db)).toHaveLength(0);
    expect(await answersOf(db, id)).toHaveLength(0);
    // 작업은 정상 종료, 재실행 없음
    expect((await qaJobs()).map((j) => j.status)).toEqual(['succeeded']);
    expect(await h.run()).toBe('idle');
    // 로그: 단계·후보 수·건너뛴 수만 있고 질문·본문 문구가 없다
    const rec = h.captured.records.find((r) => r.msg === 'qa.context_budget_too_small')!;
    expect(rec).toMatchObject({ questionId: id, provider: 'mock', stage: 'retrieval' });
    expect(Number(rec.budget)).toBeGreaterThanOrEqual(1000);
    expect(Number(rec['fused'])).toBeGreaterThan(0);
    expect(Number(rec['budgetSkipped'])).toBeGreaterThan(0);
    expect(h.captured.records.some((r) => r.msg === 'qa.report_not_ready')).toBe(false);
    expect(h.captured.text()).not.toContain('반도체');
    expect(h.captured.text()).not.toContain('큰 문단');
  });

  it('예산이 넉넉하면 같은 보고서도 호출까지 간다 (대조)', async () => {
    const big = await bigReport();
    const spy = generateSpy(genResult(qaJson([], false)));
    const h = createQaHarness({ db, clock, generate: spy.fn });
    const id = await runOne(h, QUESTION, big.reportId);
    expect((await questionOf(db, id))!.errorClass).not.toBe('context_budget_too_small');
    expect(spy.calls).toHaveLength(1);
  });

  it('검색 결과가 비면 종전대로 report_not_ready 이고 로그에 fused 0·budgetSkipped 0 이 남는다', async () => {
    await db.execute(sql`UPDATE report_chunk SET embedding_model = 'zzz'`);
    const spy = generateSpy(genResult(validQaOutput()));
    const h = createQaHarness({ db, clock, generate: spy.fn });
    const id = await runOne(h, 'zzqxv wwvvk');
    expect((await questionOf(db, id))!.errorClass).toBe('report_not_ready');
    const rec = h.captured.records.find((r) => r.msg === 'qa.report_not_ready')!;
    expect(rec).toMatchObject({ questionId: id, stage: 'retrieval', fused: 0, budgetSkipped: 0 });
    expect(h.captured.records.some((r) => r.msg === 'qa.context_budget_too_small')).toBe(false);
  });

  it('Ollama 가 아닌 제공자(mock)에서 LLM_MAX_INPUT_CHARS=1000 이면 사전 확인으로 실패한다: 임베딩 0회', async () => {
    const spy = generateSpy(genResult(validQaOutput()));
    const h = createQaHarness({ db, clock, generate: spy.fn, cfg: { maxInputChars: 1000 } });
    const id = await runOne(h);
    const q = (await questionOf(db, id))!;
    expect(q).toMatchObject({
      status: 'failed',
      errorClass: 'context_budget_too_small',
      provider: 'mock',
    });
    expect(q.embedModel).toBeNull();
    expect(h.embedCalls()).toBe(0);
    expect(spy.calls).toHaveLength(0);
    expect(await allCallsOf(db)).toHaveLength(0);
    const rec = h.captured.records.find((r) => r.msg === 'qa.context_budget_too_small')!;
    expect(rec).toMatchObject({ provider: 'mock', minBudget: 1000 });
    expect(rec['stage']).toBeUndefined();
    expect(Number(rec.budget)).toBeLessThan(1000);
  });
});

describe('저장 전 문자열 정리 (DB 1): NUL·짝 없는 서로게이트', () => {
  const rawText = async (id: number) =>
    String(
      (await db.execute(sql`SELECT output_raw->>'text' AS t FROM qa_question WHERE id = ${id}`))
        .rows[0]!['t'],
    );
  const hasLoneSurrogate = (t: string) =>
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(t);

  it('응답 원문에 NUL 이 있어도 저장이 성공하고 output_raw.text 에는 NUL 이 없다', async () => {
    const out = `${validQaOutput()}\u0000\u0000꼬리`;
    const h = createQaHarness({ db, clock, generate: generateSpy(genResult(out)).fn });
    const id = await runOne(h);
    const q = (await questionOf(db, id))!;
    // JSON 뒤에 쓰레기가 붙어 검증은 실패하지만 저장은 커밋된다
    expect(q.status).toBe('validation_failed');
    const t = await rawText(id);
    expect(t).toBe(`${validQaOutput()}꼬리`);
    expect(t).not.toContain('\u0000');
    expect((await qaJobs()).map((j) => j.status)).toEqual(['succeeded']);
    expect(h.captured.records.some((r) => r.msg === 'qa.persist_failed')).toBe(false);
  });

  it('stop_reason 의 NUL 도 제거되어 저장되고 나머지 흐름(검증·답변 저장)은 그대로다', async () => {
    const h = createQaHarness({
      db,
      clock,
      generate: generateSpy(genResult(validQaOutput(), { stopReason: 'st\u0000op' })).fn,
    });
    const id = await runOne(h);
    const q = (await questionOf(db, id))!;
    expect(q.status).toBe('ready');
    expect(q.stopReason).toBe('stop');
  });

  it('stop_reason 이 NUL 뿐이면 null 로 저장된다', async () => {
    const h = createQaHarness({
      db,
      clock,
      generate: generateSpy(genResult(validQaOutput(), { stopReason: '\u0000\u0000' })).fn,
    });
    const id = await runOne(h);
    expect((await questionOf(db, id))!.stopReason).toBeNull();
  });

  it('65,536자 경계에서 서로게이트 쌍이 잘려도 저장이 성공하고 text 는 U+FFFD 로 정리된다', async () => {
    // 65,535 자 뒤에 이모지(2 코드 단위): slice(0, 65536) 이 높은 서로게이트에서 끊긴다
    const body = validQaOutput();
    const huge = `${body}${' '.repeat(65_535 - body.length)}😀뒤`;
    expect(huge.charCodeAt(65_535)).toBe(0xd83d);
    const h = createQaHarness({ db, clock, generate: generateSpy(genResult(huge)).fn });
    const id = await runOne(h);
    const q = (await questionOf(db, id))!;
    expect(q.status).toBe('validation_failed');
    const t = await rawText(id);
    expect(t).toHaveLength(65_536);
    expect(t.endsWith('\uFFFD')).toBe(true);
    expect(hasLoneSurrogate(t)).toBe(false);
    expect((await qaJobs()).map((j) => j.status)).toEqual(['succeeded']);
  });

  it('응답 중간의 짝 없는 서로게이트도 U+FFFD 로 바뀌어 저장된다 (온전한 이모지는 그대로)', async () => {
    const out = `${validQaOutput()} \ud83d 중간 😀 \ude00 끝`;
    const h = createQaHarness({ db, clock, generate: generateSpy(genResult(out)).fn });
    const id = await runOne(h);
    const t = await rawText(id);
    expect(t).toBe(`${validQaOutput()} \uFFFD 중간 😀 \uFFFD 끝`);
  });
});

describe('저장 트랜잭션 실패 위생 (코드 F2, P2-23)', () => {
  const SENT = 'SENTINELPERSIST3b8f';

  async function withAnswerTrigger(run: () => Promise<void>) {
    await db.execute(
      sql.raw(
        `CREATE OR REPLACE FUNCTION zz_test_fn_qa_answer() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'forced persist failure for %', NEW.text; END; $$ LANGUAGE plpgsql`,
      ),
    );
    await db.execute(
      sql.raw(
        `CREATE TRIGGER zz_test_trg BEFORE INSERT ON qa_answer FOR EACH ROW EXECUTE FUNCTION zz_test_fn_qa_answer()`,
      ),
    );
    try {
      await run();
    } finally {
      await db.execute(sql.raw(`DROP TRIGGER IF EXISTS zz_test_trg ON qa_answer`));
      await db.execute(sql.raw(`DROP FUNCTION IF EXISTS zz_test_fn_qa_answer()`));
    }
  }

  it('저장이 DB 오류로 실패하면 jobs.last_error 는 고정 문구뿐이고 문장·인용·질문 본문이 어디에도 없다', async () => {
    const out = qaJson([{ text: `${SENT} 매출 설명`, quotes: [Q_REVENUE] }]);
    const h = createQaHarness({ db, clock, generate: generateSpy(genResult(out)).fn });
    await withAnswerTrigger(async () => {
      const id = await h.ask(seeded.reportId, `${SENT} 매출액은?`);
      await h.drain();
      const [job] = await qaJobs();
      // maxAttempts 1 이라 재시도 없이 dead 가 된다
      expect(job!.status).toBe('dead');
      // 러너의 describeError 가 오류 이름을 앞에 붙인다: 고정 문구 외에는 아무것도 없다
      expect(job!.lastError).toBe(`Error: ${PERSIST_FAILED_MESSAGE}`);
      // 저장이 롤백되어 질문은 generating 으로 남고(스윕이 정리), 호출 원장은 succeeded 다
      expect((await questionOf(db, id))!.status).toBe('generating');
      expect(await answersOf(db, id)).toHaveLength(0);
      expect(await qaCitationsOf(db)).toHaveLength(0);
      expect((await qaCallsOf(db)).map((c) => c.status)).toEqual(['succeeded']);
      expect(JSON.stringify(await db.select().from(jobs))).not.toContain(SENT);
      expect(JSON.stringify(await db.select().from(jobs))).not.toContain('forced persist failure');
    });
    // 로그: qa.persist_failed 는 {questionId, code, errName} 뿐이고 DB 오류 문구·본문이 없다
    const rec = h.captured.records.find((r) => r.msg === 'qa.persist_failed')!;
    expect(rec).toBeDefined();
    // 러너가 붙이는 작업 맥락(queue·jobId·attempt)과 기본 필드를 뺀 핸들러 필드
    const {
      level: _l,
      msg: _m,
      ts: _t,
      time: _ti,
      queue: _q,
      jobId: _j,
      attempt: _a,
      ...fields
    } = rec as Record<string, unknown>;
    expect(Object.keys(fields).sort()).toEqual(['code', 'errName', 'questionId']);
    expect(fields['code']).toBe('P0001');
    // errName 은 생성자 이름뿐이다 (문구·매개변수 아님): drizzle 이 감싼 오류
    expect(fields['errName']).toBe('DrizzleQueryError');
    expect(h.captured.text()).not.toContain(SENT);
    expect(h.captured.text()).not.toContain('forced persist failure');
    expect(h.captured.text()).not.toMatch(/INSERT|insert into|params/);
  });

  it('저장 실패 뒤 스윕이 질문을 lease_expired 로 정리하고 재실행은 외부 호출을 더 하지 않는다', async () => {
    const out = qaJson([{ text: '매출 설명', quotes: [Q_REVENUE] }]);
    const spy = generateSpy(genResult(out));
    const h = createQaHarness({ db, clock, generate: spy.fn });
    await withAnswerTrigger(async () => {
      await h.ask(seeded.reportId, '매출액은?');
      await h.drain();
    });
    clock.advance(3_600_000);
    await sweepQaQuestions(db, clock.now());
    const [q] = await db.select().from(qaQuestion);
    expect(q!.status).toBe('failed');
    expect(q!.errorClass).toBe('lease_expired');
    expect(spy.calls).toHaveLength(1);
  });
});
