// P2-M1 M1-7: report.discover 핸들러는 deps.documents 와 deps.reports 가 모두 있을 때만 등록된다
// (REPORT_DISCOVERY_ENABLED=false 이어도 이미 등록된 보고서 원문 수집은 documents 설정으로 계속된다)
import { afterAll, describe, expect, it } from 'vitest';
import { queuesForLane } from '@/core/jobs/runner';
import { createHandlers } from '@/worker/handlers';
import { createDartHarness } from '../../support/dart-client';
import { DOCUMENT_CFG } from '../../support/summary-pipeline';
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
      'master.market_sync',
      'master.sync',
      'notify.slack',
      'poll.run',
    ]);
  });
});
