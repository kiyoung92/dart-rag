// P2-M1 M1-7: report.discover 핸들러는 deps.documents 와 deps.reports 가 모두 있을 때만 등록된다
// P2-M2 M2-12: report.index 핸들러는 deps.reportIndex 가 있을 때만 등록되며 텍스트 생성 제공자(deps.llm·summary)와 무관하다
// (REPORT_DISCOVERY_ENABLED=false 이어도 이미 등록된 보고서 원문 수집은 documents 설정으로 계속된다)
import { afterAll, describe, expect, it } from 'vitest';
import { queuesForLane } from '@/core/jobs/runner';
import { createHandlers } from '@/worker/handlers';
import { createDartHarness } from '../../support/dart-client';
import { createEmbedFake, OLLAMA_BASE } from '../../support/embed-fixtures';
import { makeLlmDeps } from '../../support/llm-fixtures';
import { DOCUMENT_CFG, SUMMARY_CFG } from '../../support/summary-pipeline';
import { createTestDb } from '../../support/db';

const { db, close } = createTestDb();
afterAll(async () => close());
const client = () => createDartHarness({ db }).client;
const reports = { lookbackDays: 730, pageCount: 100 };

describe('report.discover 핸들러 등록', () => {
  it('documents·reports 가 모두 있으면 등록되고 dart 레인 큐 목록에 들어간다', () => {
    const handlers = createHandlers({ db, client: client(), documents: DOCUMENT_CFG, reports });
    expect(handlers['report.discover']).toBeTypeOf('function');
    expect(handlers['document.fetch']).toBeTypeOf('function');
    expect(queuesForLane('dart', handlers)).toContain('report.discover');
  });

  it('reports 없이 documents 만 있으면 report.discover 는 없고 document.fetch 는 있다 (REPORT_DISCOVERY_ENABLED 와 무관하게 원문 수집 유지)', () => {
    const handlers = createHandlers({ db, client: client(), documents: DOCUMENT_CFG });
    expect(handlers['report.discover']).toBeUndefined();
    expect(handlers['document.fetch']).toBeTypeOf('function');
    expect(queuesForLane('dart', handlers)).not.toContain('report.discover');
  });

  it('reports 만 있고 documents 가 없으면 등록되지 않는다 (원문 설정 없이는 보고서 원문을 받을 수 없다)', () => {
    const handlers = createHandlers({ db, client: client(), reports });
    expect(handlers['report.discover']).toBeUndefined();
    expect(handlers['document.fetch']).toBeUndefined();
  });

  it('둘 다 없으면(M2 기본) report.discover 도 document.fetch 도 없다', () => {
    const handlers = createHandlers({ db, client: client() });
    expect(Object.keys(handlers).sort()).toEqual([
      'backfill.company',
      'fin.bulk_load',
      'fin.fetch_full',
      'master.market_sync',
      'master.sync',
      'notify.slack',
      'ownership.refresh',
      'poll.run',
    ]);
  });
});

describe('report.index 핸들러 등록 (P2-M2, REPORT_INDEX_ENABLED)', () => {
  const reportIndex = () => ({
    fetch: createEmbedFake().fetch,
    ollamaBaseUrl: OLLAMA_BASE,
    embedModel: 'bge-m3',
  });

  it('deps.reportIndex 가 있으면 등록되고 llm 레인 큐 목록에 들어간다 (llm·documents·summary 설정 없이도)', () => {
    const handlers = createHandlers({ db, client: client(), reportIndex: reportIndex() });
    expect(handlers['report.index']).toBeTypeOf('function');
    expect(queuesForLane('llm', handlers)).toEqual(['report.index']);
    // 요약·원문 핸들러는 없다
    expect(handlers['summary.generate']).toBeUndefined();
    expect(handlers['document.fetch']).toBeUndefined();
  });

  it('deps.reportIndex 가 없으면(REPORT_INDEX_ENABLED=false) 등록되지 않는다 — 어떤 다른 설정이 있어도', () => {
    const llm = makeLlmDeps({ env: { provider: 'ollama' } }).deps;
    for (const deps of [
      { db, client: client() },
      { db, client: client(), documents: DOCUMENT_CFG, reports },
      { db, client: client(), llm },
      { db, client: client(), llm, summary: SUMMARY_CFG },
    ]) {
      const handlers = createHandlers(deps);
      expect(handlers['report.index']).toBeUndefined();
      expect(queuesForLane('llm', handlers)).not.toContain('report.index');
    }
  });

  it.each(['none', 'mock', 'ollama', 'anthropic', 'openai'] as const)(
    '텍스트 생성 제공자가 %s 이어도 색인 핸들러는 같은 방식으로 등록된다 (임베딩은 제공자와 독립, D11)',
    (provider) => {
      const llm = makeLlmDeps({ env: { provider } }).deps;
      const handlers = createHandlers({
        db,
        client: client(),
        llm,
        summary: { ...SUMMARY_CFG, envProvider: provider },
        reportIndex: reportIndex(),
      });
      expect(handlers['report.index']).toBeTypeOf('function');
      expect(handlers['summary.generate']).toBeTypeOf('function');
      expect(queuesForLane('llm', handlers).sort()).toEqual(['report.index', 'summary.generate']);
    },
  );

  it('deps.llm 이 없고 summary 도 없어도 reportIndex 만으로 등록된다 (요약 설정 오류와 독립)', () => {
    expect(() =>
      createHandlers({ db, client: client(), reportIndex: reportIndex() }),
    ).not.toThrow();
    // 요약 설정만 있고 llm 이 없으면 기존처럼 기동 시점에 실패한다 (색인 설정이 이를 가리지 않는다)
    expect(() =>
      createHandlers({
        db,
        client: client(),
        summary: SUMMARY_CFG,
        reportIndex: reportIndex(),
      }),
    ).toThrow(/llm/);
  });
});
