// AC5: 경쟁사를 제거하면 그 corp_code 로의 list.json 호출이 없고, 기존 공시는 기본 피드에서 빠지며
// "이전 경쟁사 포함" 필터에서 보인다. 다시 추가해도 이미 저장된 rcept_no 에 대한 알림은 0건이다.
// AC32: 우리 회사 교체는 다음 폴링부터 적용되고 이전 알림의 역할 라벨은 유지된다.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runPoll } from '@/core/ingestion/poll';
import { addPeer, removePeer, setOurCompany } from '@/core/workspace/service';
import { alert } from '@/db/schema/alerts';
import { filing } from '@/db/schema/filings';
import { apiCallLedger } from '@/db/schema/ops';
import { getFeed } from '@/server/queries/feed';
import { parseFeedQuery } from '@/lib/feed-query';
import { createTestDb, truncateAll } from '../../support/db';
import { installWebDeps, uninstallWebDeps } from '../../support/web';
import {
  code,
  createDrain,
  createIngestHarness,
  listItem,
  paged,
  seedCorps,
} from '../../support/ingestion';

const { db, close } = createTestDb();
const POLL = { lookbackDays: 7, pageCount: 100 };

beforeEach(async () => {
  await truncateAll(db);
  await seedCorps(db, 4);
});
afterEach(() => uninstallWebDeps());
afterAll(async () => close());

const MERGER = '주요사항보고서(회사합병결정)';

describe('AC5: 경쟁사 제거와 재추가', () => {
  it('제거 후에는 해당 corp_code 호출이 없고, 피드에서 빠졌다가 former=1 에서 보인다. 재추가는 재알림 없음', async () => {
    const h = createIngestHarness({ db });
    await installWebDeps({ db, clock: h.clock });
    const ctx = () => ({ now: h.clock.now(), actor: 'admin' });
    const deps = { db, client: h.client, clock: h.clock, logger: h.captured.logger };
    const drain = createDrain(h, db);

    await setOurCompany(db, code(1), ctx());
    await addPeer(db, code(2), ctx());
    h.onList((q) => {
      const n = Number(q.corpCode);
      return paged([
        [listItem(n, { rcept_no: `2026030200000${n}`, report_nm: MERGER, rcept_dt: '20260302' })],
      ])(q);
    });
    await drain(); // 백필 (이미 같은 rcept_no 공시가 들어옴, 알림 없음)
    expect(await db.select().from(alert)).toHaveLength(0);
    // 정기 폴링: 기존 공시는 이미 저장되어 있어 신규 0
    h.clock.advance(60_000);
    await runPoll(deps, POLL, { kind: 'manual' });
    expect(await db.select().from(alert)).toHaveLength(0);

    // 새 공시 하나를 경쟁사에서 받아 알림이 생긴 상태를 만든다
    h.onList((q) => {
      const n = Number(q.corpCode);
      return paged([
        [
          listItem(n, { rcept_no: `2026030300000${n}`, report_nm: MERGER, rcept_dt: '20260303' }),
          listItem(n, { rcept_no: `2026030200000${n}`, report_nm: MERGER, rcept_dt: '20260302' }),
        ],
      ])(q);
    });
    await runPoll(deps, POLL, { kind: 'manual' });
    expect((await db.select().from(alert)).map((a) => a.rceptNo).sort()).toEqual([
      '20260303000001',
      '20260303000002',
    ]);

    // 경쟁사 제거
    h.clock.advance(60_000);
    await removePeer(db, code(2), ctx());
    const removedAt = h.clock.now();
    await drain(); // 제거된 구성원의 백필 작업(있다면)은 no-op
    const fetchBefore = h.fetch.calls.length;
    h.clock.advance(60_000);
    await runPoll(deps, POLL, { kind: 'manual' });
    const corpsCalled = h.fetch.calls
      .slice(fetchBefore)
      .map((c) => new URL(c.url).searchParams.get('corp_code'));
    expect(corpsCalled).toEqual([code(1)]); // 제거된 회사로 호출 없음
    const ledger2 = (await db.select().from(apiCallLedger)).filter((l) => l.corpCode === code(2));
    expect(ledger2.length).toBeGreaterThan(0); // 제거 전 호출 이력은 보존
    expect(ledger2.every((l) => l.calledAt.getTime() <= removedAt.getTime())).toBe(true);

    // 기본 피드에서는 제외, former=1 이면 이전 경쟁사로 표시
    const defaultFeed = await getFeed(parseFeedQuery(new URLSearchParams('')));
    expect(defaultFeed.items.every((i) => i.corpCode === code(1))).toBe(true);
    const withFormer = await getFeed(parseFeedQuery(new URLSearchParams('former=1')));
    const former = withFormer.items.filter((i) => i.corpCode === code(2));
    expect(former.length).toBe(2);
    expect(former.every((i) => i.role === 'former')).toBe(true);

    // 재추가: 새 구성원 행 + 백필. 이미 저장된 rcept_no 는 재알림 없음
    h.clock.advance(60_000);
    const alertsBefore = await db.select().from(alert);
    const filingsBefore = await db.select().from(filing);
    await addPeer(db, code(2), ctx());
    await drain();
    expect(await db.select().from(alert)).toEqual(alertsBefore);
    expect(await db.select().from(filing)).toEqual(filingsBefore);
    // 재추가 후 정기 폴링에서도 같은 공시는 재알림 없음
    await runPoll(deps, POLL, { kind: 'manual' });
    expect(await db.select().from(alert)).toEqual(alertsBefore);
    // 이제 경쟁사로 보이고(role=peer), 새 공시는 알림이 생긴다
    h.onList((q) =>
      paged([
        [
          listItem(Number(q.corpCode), {
            rcept_no: '20260304000002',
            report_nm: MERGER,
            rcept_dt: '20260304',
          }),
        ],
      ])(q),
    );
    await runPoll(deps, POLL, { kind: 'manual' });
    expect((await db.select().from(alert)).some((a) => a.rceptNo === '20260304000002')).toBe(true);
  });
});

describe('AC32: 우리 회사 교체', () => {
  it('교체 후 다음 폴링부터 새 우리 회사가 우리 회사로 알림, 이전 알림의 역할 라벨은 유지', async () => {
    const h = createIngestHarness({ db });
    const ctx = () => ({ now: h.clock.now(), actor: 'admin' });
    const deps = { db, client: h.client, clock: h.clock, logger: h.captured.logger };
    const drain = createDrain(h, db);
    await setOurCompany(db, code(1), ctx());
    await drain();
    h.onList((q) =>
      paged([
        [
          listItem(Number(q.corpCode), {
            rcept_no: `20260303${q.corpCode!.slice(-2)}0001`,
            report_nm: '주식등의대량보유상황보고서(일반)',
            rcept_dt: '20260303',
          }),
        ],
      ])(q),
    );
    await runPoll(deps, POLL, { kind: 'manual' });
    const first = await db.select().from(alert);
    expect(first.map((a) => [a.corpCode, a.roleAtDetection])).toEqual([[code(1), 'our']]);

    h.clock.advance(60_000);
    await setOurCompany(db, code(3), ctx()); // 우리 회사 교체: 1 종료, 3 시작
    await drain();
    h.clock.advance(60_000);
    h.onList((q) =>
      paged([
        [
          listItem(Number(q.corpCode), {
            rcept_no: `20260304${q.corpCode!.slice(-2)}0002`,
            report_nm: '주식등의대량보유상황보고서(일반)',
            rcept_dt: '20260304',
          }),
        ],
      ])(q),
    );
    const res = await runPoll(deps, POLL, { kind: 'manual' });
    expect(res.companies).toBe(1); // 이전 우리 회사는 더 이상 폴링하지 않음
    const all = await db.select().from(alert);
    expect(all.map((a) => [a.corpCode, a.roleAtDetection]).sort()).toEqual([
      [code(1), 'our'],
      [code(3), 'our'],
    ]);
  });
});
