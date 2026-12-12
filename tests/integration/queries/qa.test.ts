// P2-M3 M3-12 (P2-17, ADR-047): Q&A 읽기 모델 getQaQuestions / getQaQuestion / getQaAskState
// - 이력: 최신 질문 먼저(id DESC), 20건씩, 상태 라벨. 질문·답변은 공개
// - 방문자: 진단 열(오류 코드·토큰·입력 크기·발췌 수·버린 수·시작 시각)을 쿼리 단계에서 읽지 않는다 (admin = null)
// - output_raw 는 어떤 쿼리도 읽지 않는다
// - 문장·인용은 ready 일 때만, partial 은 dropped_* 에서 계산, numberWarning 은 문장별
// - 질문 화면 상태: 현재 보고서 목록(askable·isFormer), 제공자 사용 여부, 대기 질문, 오늘 Q&A 호출 수·상한
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { upsertActiveProvider } from '@/core/llm-settings/repository';
import { addCompany, removeCompany } from '@/core/workspace/service';
import { corp } from '@/db/schema/master';
import { report } from '@/db/schema/reports';
import { LLM_ERROR_LABELS, QA_PAGE_SIZE, QA_STATUS_LABELS } from '@/server/contracts';
import { getQaAskState, getQaQuestion, getQaQuestions } from '@/server/queries/qa';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import {
  Q_MARGIN,
  Q_REVENUE,
  REPORT_START,
  createQaHarness,
  qaJson,
  questionOf,
  seedLlmCalls,
  seedQaReport,
  validQaOutput,
  type SeededQaReport,
} from '../../support/qa';
import { genResult, generateSpy } from '../../support/summary-fixtures';
import { installWebDeps, uninstallWebDeps } from '../../support/web';

/** 출력 문자열(또는 오류)을 돌려주는 generate 가짜 */
const genResultOf = (output: string | Error) =>
  generateSpy(output instanceof Error ? output : genResult(output)).fn;

const { db, close } = createTestDb();
const clock = createFakeClock(REPORT_START);
const ADMIN = { includeAdminDetails: true };
const VISITOR = { includeAdminDetails: false };
let seeded: SeededQaReport;

beforeEach(async () => {
  clock.set(REPORT_START);
  await truncateAll(db);
  await installWebDeps({ db, clock, llmProvider: 'mock', qaDailyCap: 7 });
  await db.insert(corp).values({ corpCode: '00126380', corpName: '삼성전자', stockCode: '005930' });
  seeded = await seedQaReport(db, clock, { corpCode: '00126380' });
});
afterEach(() => {
  uninstallWebDeps();
  vi.restoreAllMocks();
});
afterAll(async () => close());

/** 파이프라인으로 질문 1건을 끝까지 처리한다 */
async function answer(question: string, output: string, o: { reportId?: number } = {}) {
  const h = createQaHarness({ db, clock, generate: genResultOf(output) });
  const id = await h.ask(o.reportId ?? seeded.reportId, question);
  await h.drain();
  clock.advance(1000);
  return id;
}

describe('getQaQuestions: 이력', () => {
  it('질문이 없으면 빈 목록 (page 1, pageSize 20, total 0)', async () => {
    expect(await getQaQuestions({}, db)).toEqual({
      items: [],
      page: 1,
      pageSize: QA_PAGE_SIZE,
      total: 0,
    });
  });

  it('최신 질문(id)이 먼저, 회사명·사업연도·rcept_no·상태 라벨·ISO 시각이 담긴다', async () => {
    const a = await answer('첫 질문입니다 매출액', validQaOutput());
    const b = await answer('둘째 질문입니다 영업이익', qaJson([], false));
    const page = await getQaQuestions({}, db);
    expect(page.total).toBe(2);
    expect(page.items.map((i) => i.id)).toEqual([b, a]);
    expect(page.items[0]).toMatchObject({
      id: b,
      reportId: seeded.reportId,
      corpCode: '00126380',
      corpName: '삼성전자',
      fiscalPeriod: '2025.12',
      rceptNo: seeded.rceptNo,
      question: '둘째 질문입니다 영업이익',
      status: 'no_evidence',
      label: QA_STATUS_LABELS.no_evidence,
    });
    expect(page.items[1]).toMatchObject({ status: 'ready', label: QA_STATUS_LABELS.ready });
    expect(page.items[0]!.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
    expect(page.items[0]!.completedAt).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
    // 요약 목록에는 답변 본문·진단 정보가 없다
    expect(Object.keys(page.items[0]!).sort()).toEqual(
      [
        'completedAt',
        'corpCode',
        'corpName',
        'createdAt',
        'fiscalPeriod',
        'id',
        'label',
        'question',
        'rceptNo',
        'reportId',
        'status',
      ].sort(),
    );
  });

  it('회사가 corp 에 없으면 회사명 대신 corp_code 를 쓴다', async () => {
    await db.execute(sql`DELETE FROM corp`);
    await answer('질문 매출액', validQaOutput());
    expect((await getQaQuestions({}, db)).items[0]!.corpName).toBe('00126380');
  });

  it('대기 중(queued)·실패 질문도 상태 라벨과 함께 보인다 (완료 시각 null)', async () => {
    const h = createQaHarness({ db, clock });
    const id = await h.ask(seeded.reportId, '대기 질문');
    const [item] = (await getQaQuestions({}, db)).items;
    expect(item).toMatchObject({
      id,
      status: 'queued',
      label: QA_STATUS_LABELS.queued,
      completedAt: null,
    });
  });

  it('20건씩 쪽을 나눈다: 25건이면 1쪽 20건, 2쪽 5건, 범위 밖은 빈 items 이고 total 은 유지', async () => {
    await db.execute(sql`
      INSERT INTO qa_question (report_id, question, status, created_at, completed_at, error_class)
      SELECT ${seeded.reportId}, '질문 ' || g, 'failed', now(), now(), 'internal_error' FROM generate_series(1, 25) g
    `);
    const p1 = await getQaQuestions({ page: 1 }, db);
    const p2 = await getQaQuestions({ page: 2 }, db);
    const p3 = await getQaQuestions({ page: 3 }, db);
    expect([p1.items.length, p2.items.length, p3.items.length]).toEqual([20, 5, 0]);
    expect([p1.total, p2.total, p3.total]).toEqual([25, 25, 25]);
    expect([p1.page, p2.page, p3.page]).toEqual([1, 2, 3]);
    const ids = [...p1.items, ...p2.items].map((i) => i.id);
    expect(ids).toEqual([...ids].sort((x, y) => y - x));
    expect(new Set(ids).size).toBe(25);
  });

  it.each([undefined, 0, -3, 1.5, Number.NaN])('잘못된 page(%s)는 1쪽으로 본다', async (page) => {
    await answer('질문 매출액', validQaOutput());
    const res = await getQaQuestions({ page: page as number }, db);
    expect(res.page).toBe(1);
    expect(res.items).toHaveLength(1);
  });

  it('공개 목록은 진단 열·output_raw 를 읽지 않는다 (SELECT 문 검사)', async () => {
    await answer('질문 매출액', validQaOutput());
    const spy = vi.spyOn(db, 'execute');
    await getQaQuestions({}, db);
    const texts = spy.mock.calls.map((c) => JSON.stringify(c[0]));
    expect(texts.length).toBeGreaterThan(0);
    for (const t of texts) {
      for (const col of [
        'output_raw',
        'error_class',
        'input_tokens',
        'output_tokens',
        'context_chunks',
        'input_chars',
        'dropped_',
        'started_at',
        'embed_model',
        'stop_reason',
      ]) {
        expect(t, col).not.toContain(col);
      }
    }
  });
});

describe('getQaQuestion: 상세', () => {
  it('ready: 문장(seq 순)·인용(구절·파일·문단 ID)·D7 경고·모델 정보가 담긴다', async () => {
    const id = await answer('반도체 부문 매출액은?', validQaOutput());
    const dto = (await getQaQuestion(id, VISITOR, db))!;
    expect(dto).toMatchObject({
      id,
      status: 'ready',
      label: QA_STATUS_LABELS.ready,
      partial: false,
      noEvidence: false,
      provider: 'mock',
      modelUsed: 'mock',
      corpName: '삼성전자',
      question: '반도체 부문 매출액은?',
    });
    expect(dto.promptVersion).toMatch(/\S/);
    expect(dto.generatedAt).toBe(dto.completedAt);
    expect(dto.statements).toHaveLength(2);
    expect(dto.statements.map((s) => s.numberWarning)).toEqual([true, false]);
    expect(dto.statements[0]!.text).toBe('반도체 부문 매출액은 약 35,000억 원이다');
    expect(dto.statements[0]!.citations).toEqual([
      { id: expect.any(Number), fileName: 'main.xml', paraId: 'p00001', quote: Q_REVENUE },
    ]);
    expect(dto.statements[1]!.citations.map((c) => c.quote)).toEqual([Q_MARGIN]);
    // 방문자에게는 진단 정보가 없다
    expect(dto.admin).toBeNull();
  });

  it('한 문장에 인용이 여러 개면 id 순서로 담는다', async () => {
    const id = await answer(
      '매출액과 영업이익은?',
      qaJson([{ text: '두 근거', quotes: [Q_MARGIN, Q_REVENUE] }]),
    );
    const dto = (await getQaQuestion(id, VISITOR, db))!;
    expect(dto.statements[0]!.citations.map((c) => c.quote)).toEqual([Q_MARGIN, Q_REVENUE]);
  });

  it('partial: ready 이면서 버린 문장·인용이 있을 때만 true', async () => {
    const full = await answer('질문 하나 매출액', validQaOutput());
    const part = await answer(
      '질문 둘 매출액',
      qaJson([
        { text: '진짜 문장', quotes: [Q_REVENUE, '존재하지 않는 구절 조작 인용입니다'] },
        { text: '조작 문장', quotes: ['전부 조작된 구절입니다 정말로'] },
      ]),
    );
    expect((await getQaQuestion(full, VISITOR, db))!.partial).toBe(false);
    const p = (await getQaQuestion(part, VISITOR, db))!;
    expect(p.partial).toBe(true);
    expect(p.statements).toHaveLength(1);
    expect(p.status).toBe('ready');
  });

  it('no_evidence: noEvidence true, 문장 없음, partial false', async () => {
    const id = await answer('질문 매출액', qaJson([], false));
    const dto = (await getQaQuestion(id, VISITOR, db))!;
    expect(dto).toMatchObject({
      status: 'no_evidence',
      noEvidence: true,
      partial: false,
      statements: [],
      generatedAt: null,
    });
  });

  it('문장·인용은 ready 일 때만 읽는다: 다른 상태에서는 빈 배열 (답변 행이 남아 있어도)', async () => {
    const id = await answer('질문 매출액', validQaOutput());
    // 상태를 failed 로 바꿔도(비정상 데이터) 문장을 내보내지 않는다
    await db.execute(
      sql`UPDATE qa_question SET status = 'failed', error_class = 'internal_error' WHERE id = ${id}`,
    );
    const dto = (await getQaQuestion(id, VISITOR, db))!;
    expect(dto.statements).toEqual([]);
    expect(dto.partial).toBe(false);
  });

  it('질문 원문과 답변은 그대로 돌려준다 (HTML 은 이스케이프하지 않는다 — 화면이 텍스트 노드로 그린다)', async () => {
    const q = '<script>alert(1)</script> 매출액';
    const id = await answer(q, qaJson([{ text: '<b>굵게</b> 답', quotes: [Q_REVENUE] }]));
    const dto = (await getQaQuestion(id, VISITOR, db))!;
    expect(dto.question).toBe(q);
    expect(dto.statements[0]!.text).toBe('<b>굵게</b> 답');
  });

  it.each([0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 2, 999_999])(
    '잘못된·없는 ID(%s) → null',
    async (id) => {
      await answer('질문 매출액', validQaOutput());
      expect(await getQaQuestion(id, VISITOR, db)).toBeNull();
    },
  );

  it('방문자 요청은 진단 열과 output_raw 를 SELECT 하지 않는다 (쿼리 단계에서 감춘다)', async () => {
    const id = await answer('질문 매출액', validQaOutput());
    const spy = vi.spyOn(db, 'execute');
    await getQaQuestion(id, VISITOR, db);
    const texts = spy.mock.calls.map((c) => JSON.stringify(c[0]));
    expect(texts.length).toBeGreaterThan(0);
    for (const t of texts) {
      for (const col of [
        'output_raw',
        'error_class',
        'input_tokens',
        'output_tokens',
        'context_chunks',
        'input_chars',
        'started_at',
        'embed_model',
        'stop_reason',
        'llm_call_id',
      ]) {
        expect(t, col).not.toContain(col);
      }
    }
    // 기본 인자도 방문자다
    spy.mockClear();
    const dto = (await getQaQuestion(id, undefined, db))!;
    expect(dto.admin).toBeNull();
  });

  it('관리자 요청은 진단 정보를 채우되 output_raw 는 어떤 경우에도 읽지 않는다', async () => {
    const id = await answer(
      '질문 매출액',
      qaJson([{ text: '진짜', quotes: [Q_REVENUE, '조작된 구절 인용입니다 정말'] }]),
    );
    const spy = vi.spyOn(db, 'execute');
    const dto = (await getQaQuestion(id, ADMIN, db))!;
    const texts = spy.mock.calls.map((c) => JSON.stringify(c[0]));
    for (const t of texts) expect(t).not.toContain('output_raw');
    expect(dto.admin).toMatchObject({
      errorCode: null,
      errorLabel: null,
      inputTokens: 123,
      outputTokens: 45,
      droppedCitations: 1,
      droppedStatements: 0,
    });
    expect(dto.admin!.contextChunks).toBe(seeded.chunkCount);
    expect(dto.admin!.inputChars).toBeGreaterThan(0);
    expect(dto.admin!.startedAt).toMatch(/Z$/);
    expect(JSON.stringify(dto)).not.toContain('output_raw');
  });

  it('관리자 요청: 실패 질문은 오류 코드와 한국어 라벨을 담는다 (Q&A 코드 → LLM 코드 → 기타 오류 순서)', async () => {
    const h = createQaHarness({ db, clock, generate: genResultOf(new Error('boom')) });
    const id = await h.ask(seeded.reportId, '실패할 질문');
    await h.drain();
    const dto = (await getQaQuestion(id, ADMIN, db))!;
    expect(dto.status).toBe('failed');
    expect(dto.admin).toMatchObject({
      errorCode: 'internal_error',
      errorLabel: LLM_ERROR_LABELS.internal_error,
    });
    // 방문자 상세에는 코드·라벨이 없다
    expect((await getQaQuestion(id, VISITOR, db))!.admin).toBeNull();
    // 어휘에 없는 코드(예전 버전 값)는 '기타 오류 (코드)' 로
    await db.execute(sql`UPDATE qa_question SET error_class = 'weird_new_code' WHERE id = ${id}`);
    const odd = (await getQaQuestion(id, ADMIN, db))!;
    expect(odd.admin!.errorCode).toBe('weird_new_code');
    expect(odd.admin!.errorLabel).toBe('기타 오류 (weird_new_code)');
  });

  it('상한 초과(cap_exceeded)는 오류 코드 없이 상태 라벨만 있다', async () => {
    await seedLlmCalls(db, clock, 1, 'qa_answer');
    const h = createQaHarness({ db, clock, cfg: { dailyCap: 1 } });
    const id = await h.ask(seeded.reportId, '상한 질문');
    await h.drain();
    const dto = (await getQaQuestion(id, ADMIN, db))!;
    expect(dto).toMatchObject({ status: 'cap_exceeded', label: QA_STATUS_LABELS.cap_exceeded });
    expect(dto.admin).toMatchObject({ errorCode: null, errorLabel: null });
    expect((await questionOf(db, id))!.llmCallId).toBeNull();
  });
});

describe('getQaAskState: 질문 화면 상태', () => {
  async function addReportFor(
    corpCode: string,
    name: string,
    over: { rceptNo: string; fiscalPeriod: string },
  ) {
    await db
      .insert(corp)
      .values({ corpCode, corpName: name, stockCode: null })
      .onConflictDoNothing();
    return seedQaReport(db, clock, { corpCode, ...over });
  }

  it('현재 버전 보고서만 담고 askable(ready) 여부·색인 상태를 표시한다. 회사명 → 사업연도 최신 순', async () => {
    const old = await seedQaReport(db, clock, {
      corpCode: '00126380',
      rceptNo: '20250301000001',
      fiscalPeriod: '2024.12',
    });
    const other = await addReportFor('00164779', '가나다상사', {
      rceptNo: '20260301000009',
      fiscalPeriod: '2025.12',
    });
    await db
      .update(report)
      .set({ indexStatus: 'failed', errorCode: 'index_interrupted' })
      .where(sql`id = ${other.reportId}`);
    // 대체된 보고서는 목록에 없다
    const sup = await seedQaReport(db, clock, {
      corpCode: '00126380',
      rceptNo: '20240301000001',
      fiscalPeriod: '2023.12',
      isCurrent: false,
    });
    const state = await getQaAskState(db);
    const ids = state.reports.map((r) => r.reportId);
    expect(ids).not.toContain(sup.reportId);
    expect(
      state.reports.map((r) => [r.corpName, r.fiscalPeriod, r.indexStatus, r.askable]),
    ).toEqual([
      ['가나다상사', '2025.12', 'failed', false],
      ['삼성전자', '2025.12', 'ready', true],
      ['삼성전자', '2024.12', 'ready', true],
    ]);
    expect(state.reports.find((r) => r.reportId === old.reportId)!.rceptNo).toBe('20250301000001');
  });

  it('isFormer: 워크스페이스에 없는(제외한) 회사의 보고서는 true, 추적 중이면 false', async () => {
    await addCompany(db, '00126380', { now: clock.now(), actor: 'admin' });
    expect((await getQaAskState(db)).reports[0]).toMatchObject({
      corpCode: '00126380',
      isFormer: false,
    });
    clock.advance(86_400_000);
    await removeCompany(db, '00126380', { now: clock.now(), actor: 'admin' });
    clock.advance(1000);
    expect((await getQaAskState(db)).reports[0]!.isFormer).toBe(true);
  });

  it('대기 중 질문 ID, 제공자 사용 여부, 오늘 Q&A 호출 수와 상한(QA_DAILY_CAP)', async () => {
    let state = await getQaAskState(db);
    expect(state).toMatchObject({
      providerEnabled: true,
      pendingQuestionId: null,
      callsToday: 0,
      dailyCap: 7,
    });
    const h = createQaHarness({ db, clock });
    const id = await h.ask(seeded.reportId, '대기 질문');
    await seedLlmCalls(db, clock, 3, 'qa_answer');
    await seedLlmCalls(db, clock, 4, 'filing_summary'); // 요약 호출은 세지 않는다
    state = await getQaAskState(db);
    expect(state).toMatchObject({ pendingQuestionId: id, callsToday: 3, dailyCap: 7 });
    // 끝난 질문은 대기가 아니다
    await db.execute(
      sql`UPDATE qa_question SET status = 'failed', error_class = 'internal_error', completed_at = now()`,
    );
    expect((await getQaAskState(db)).pendingQuestionId).toBeNull();
  });

  it('호출 수는 KST 오늘 날짜 기준이다 (어제 호출은 제외)', async () => {
    await seedLlmCalls(db, clock, 2, 'qa_answer');
    clock.advance(24 * 3_600_000);
    expect((await getQaAskState(db)).callsToday).toBe(0);
  });

  it('제공자가 none 이면 providerEnabled false (env 없음 + DB 설정 없음), DB 설정이 env 보다 우선한다', async () => {
    uninstallWebDeps();
    await installWebDeps({ db, clock });
    expect((await getQaAskState(db)).providerEnabled).toBe(false);
    await upsertActiveProvider(db, 'ollama', clock.now());
    expect((await getQaAskState(db)).providerEnabled).toBe(true);
    await upsertActiveProvider(db, 'none', clock.now());
    expect((await getQaAskState(db)).providerEnabled).toBe(false);
  });

  it('보고서가 없으면 빈 목록이다', async () => {
    await db.execute(sql`TRUNCATE report CASCADE`);
    expect((await getQaAskState(db)).reports).toEqual([]);
  });
});
