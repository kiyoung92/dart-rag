// C3 / D6: getStatus().halt 에 마스킹된 OpenDART 메시지(dartMessage)가 담기고, getBanners 는 EXISTS 로 판단한다.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setDartHalt } from '@/core/opendart/guard';
import { recordDartCall } from '@/core/opendart/ledger';
import { corp } from '@/db/schema/master';
import { addCompany, removeCompany } from '@/core/workspace/service';
import { upsertActiveProvider } from '@/core/llm-settings/repository';
import { getBanners, getStatus } from '@/server/queries/status';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { installWebDeps, uninstallWebDeps } from '../../support/web';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-03-02T00:00:00.000Z');
const NOW = clock.now();
const KEY = 'exampleDartApiKey2222222222222222222222';

beforeEach(async () => {
  clock.set('2026-03-02T00:00:00.000Z');
  await truncateAll(db);
  await installWebDeps({ db, clock });
});
afterEach(() => uninstallWebDeps());
afterAll(async () => close());

const halt = (over: Partial<Parameters<typeof setDartHalt>[1]> = {}) =>
  setDartHalt(db, {
    reason: 'config_error',
    until: null,
    dartStatus: '010',
    dartMessage: '등록되지 않은 인증키입니다.',
    keyFingerprint: 'abcd1234',
    now: NOW,
    ...over,
  });

describe('getStatus().halt (AC16 표시용)', () => {
  it('halt 가 없으면 null', async () => {
    expect((await getStatus(db)).halt).toBeNull();
  });

  it('config_error: 상태 코드와 OpenDART 메시지(dartMessage)와 고정 설명 문구를 돌려주고 키 지문은 노출하지 않는다', async () => {
    await halt();
    const { halt: dto } = await getStatus(db);
    expect(dto).toEqual({
      reason: 'config_error',
      until: null,
      dartStatus: '010',
      dartMessage: '등록되지 않은 인증키입니다.',
      message: 'OpenDART 인증키 설정 오류 — 관리자 확인 필요',
    });
    expect(JSON.stringify(dto)).not.toContain('abcd1234');
  });

  it('저장된 메시지가 없으면 dartMessage 는 null', async () => {
    await halt({ dartMessage: null });
    expect((await getStatus(db)).halt?.dartMessage).toBeNull();
  });

  it('rate_limited: 재개 시각(until)과 020 코드를 함께 돌려준다', async () => {
    await halt({
      reason: 'rate_limited',
      dartStatus: '020',
      dartMessage: '요청 제한을 초과하였습니다.',
      until: new Date('2026-03-02T15:05:00.000Z'),
    });
    expect((await getStatus(db)).halt).toMatchObject({
      reason: 'rate_limited',
      dartStatus: '020',
      until: '2026-03-02T15:05:00.000Z',
      dartMessage: '요청 제한을 초과하였습니다.',
    });
  });

  it('만료된 halt 는 표시하지 않는다 (until 경계 포함)', async () => {
    await halt({
      reason: 'maintenance',
      dartStatus: '800',
      until: new Date(NOW.getTime() + 60_000),
    });
    expect((await getStatus(db)).halt?.reason).toBe('maintenance');
    clock.advance(60_000);
    expect((await getStatus(db)).halt).toBeNull();
  });

  it('메시지에 키가 들어 있어도 저장 시 마스킹된 값만 돌려준다 (AC30)', async () => {
    const { maskString, registerSecret, clearRegisteredSecrets } =
      await import('@/core/shared/logger');
    registerSecret(KEY);
    try {
      await halt({ dartMessage: maskString(`bad key ${KEY} crtfc_key=${KEY}`) });
      const dto = (await getStatus(db)).halt!;
      expect(JSON.stringify(dto)).not.toContain(KEY);
    } finally {
      clearRegisteredSecrets();
    }
  });
});

describe('getStatus 기본 값', () => {
  it('빈 DB: 마스터 0행, 미구성, 배너 2개', async () => {
    const s = await getStatus(db);
    expect(s).toMatchObject({
      companies: [],
      dartCallsToday: 0,
      softCap: 10000,
      softCapReached: false,
      masterRowCount: 0,
      masterLastSyncAt: null,
      isConfigured: false,
      llmProvider: 'none',
      llmProviderSource: 'env',
    });
    expect(s.banners.map((b) => b.id)).toEqual(['master_missing', 'workspace_unconfigured']);
  });

  it('호출 원장과 구성원이 반영된다', async () => {
    await db.insert(corp).values([
      { corpCode: '00000001', corpName: '가나', stockCode: '000001' },
      { corpCode: '00000002', corpName: '다라', stockCode: '000002' },
    ]);
    await addCompany(db, '00000002', { now: NOW, actor: 'admin' });
    await addCompany(db, '00000001', { now: new Date(NOW.getTime() + 1000), actor: 'admin' });
    await recordDartCall(db, {
      calledAt: NOW,
      endpoint: 'list.json',
      purpose: 'poll',
      httpStatus: 200,
      dartStatus: '000',
      durationMs: 3,
      errorClass: null,
    });
    const s = await getStatus(db);
    expect(s.masterRowCount).toBe(2);
    expect(s.isConfigured).toBe(true);
    expect(s.dartCallsToday).toBe(1);
    // WL14: 역할 없음, 등록 시각 순서 (먼저 등록한 다라가 앞)
    expect(s.companies.map((c) => `${c.corpName}:${c.backfillStatus}`)).toEqual([
      '다라:pending',
      '가나:pending',
    ]);
    for (const c of s.companies) expect(c).not.toHaveProperty('role');
    expect(s.banners).toEqual([]);
  });
});

describe('getBanners (EXISTS 기반)', () => {
  it('마스터 행이 1건만 있어도 master_missing 이 사라진다', async () => {
    expect((await getBanners(db)).map((b) => b.id)).toContain('master_missing');
    await db.insert(corp).values({ corpCode: '00000001', corpName: '가', stockCode: null });
    expect((await getBanners(db)).map((b) => b.id)).not.toContain('master_missing');
  });

  it('WL14: 관심 회사가 1곳이라도 있으면 workspace_unconfigured 가 사라지고, 모두 제외하면 다시 나타난다', async () => {
    await db.insert(corp).values({ corpCode: '00000001', corpName: '가', stockCode: '000001' });
    const before = (await getBanners(db)).find((b) => b.id === 'workspace_unconfigured');
    expect(before?.message).toBe(
      '관심 회사가 아직 없습니다. 설정 화면에서 관심 회사를 추가하세요.',
    );
    expect(before?.message).not.toMatch(/우리 회사|경쟁사|자사/);
    await addCompany(db, '00000001', { now: NOW, actor: 'admin' });
    expect(await getBanners(db)).toEqual([]);
    await removeCompany(db, '00000001', { now: new Date(NOW.getTime() + 1000), actor: 'admin' });
    expect((await getBanners(db)).map((b) => b.id)).toContain('workspace_unconfigured');
    expect((await getStatus(db)).isConfigured).toBe(false);
  });

  it('config_error halt 는 error 배너로 나온다 (키 미포함)', async () => {
    await db.insert(corp).values({ corpCode: '00000001', corpName: '가', stockCode: '000001' });
    await addCompany(db, '00000001', { now: NOW, actor: 'admin' });
    await halt();
    const banners = await getBanners(db);
    expect(banners).toHaveLength(1);
    expect(banners[0]).toMatchObject({ id: 'dart_config_error', level: 'error' });
    expect(JSON.stringify(banners)).not.toContain('abcd1234');
  });
});

// M3 (LS1, LS9): 상태 화면의 제공자는 설정 화면에서 저장한 값(DB)이 있으면 그 값, 없으면 env LLM_PROVIDER
describe('getStatus 의 LLM 제공자 (M3)', () => {
  it('저장된 설정이 없으면 env LLM_PROVIDER 와 source=env (M2 와 동일 동작)', async () => {
    uninstallWebDeps();
    await installWebDeps({ db, clock, llmProvider: 'anthropic' });
    expect(await getStatus(db)).toMatchObject({
      llmProvider: 'anthropic',
      llmProviderSource: 'env',
    });
  });

  it('DB 에 저장된 제공자가 env 보다 우선하고 source=db 다', async () => {
    uninstallWebDeps();
    await installWebDeps({ db, clock, llmProvider: 'anthropic' });
    await upsertActiveProvider(db, 'ollama', NOW);
    expect(await getStatus(db)).toMatchObject({ llmProvider: 'ollama', llmProviderSource: 'db' });
  });

  it("DB 에 'none'(명시적 비활성)이 저장되면 env 가 openai 여도 none 이다", async () => {
    uninstallWebDeps();
    await installWebDeps({ db, clock, llmProvider: 'openai' });
    await upsertActiveProvider(db, 'none', NOW);
    expect(await getStatus(db)).toMatchObject({ llmProvider: 'none', llmProviderSource: 'db' });
  });

  it('env mock 은 저장된 설정이 없을 때만 그대로 보인다', async () => {
    uninstallWebDeps();
    await installWebDeps({ db, clock, llmProvider: 'mock' });
    expect(await getStatus(db)).toMatchObject({ llmProvider: 'mock', llmProviderSource: 'env' });
    await upsertActiveProvider(db, 'openai', NOW);
    expect(await getStatus(db)).toMatchObject({ llmProvider: 'openai', llmProviderSource: 'db' });
  });

  it('제공자를 바꿔도 오늘 LLM 호출 수(원장)에는 영향이 없다', async () => {
    await upsertActiveProvider(db, 'openai', NOW);
    expect((await getStatus(db)).llmCallsToday).toBe(0);
  });
});
