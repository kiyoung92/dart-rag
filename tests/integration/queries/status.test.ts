// C3 / D6: getStatus().halt 에 마스킹된 OpenDART 메시지(dartMessage)가 담기고, getBanners 는 EXISTS 로 판단한다.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setDartHalt } from '@/core/opendart/guard';
import { recordDartCall } from '@/core/opendart/ledger';
import { sql } from 'drizzle-orm';
import { corp } from '@/db/schema/master';
import { companyPollState } from '@/db/schema/filings';
import { addCompany, removeCompany } from '@/core/workspace/service';
import { upsertActiveProvider } from '@/core/llm-settings/repository';
import { getBanners, getStatus } from '@/server/queries/status';
import { seedLlmCalls } from '../../support/qa';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { installWebDeps, uninstallWebDeps } from '../../support/web';

// M6: 상태·배너 읽기는 기본이 방문자 형태라 관리자 상세(진단 정보·설정 배너)가 필요한 단언은 관리자 옵션으로 호출한다
const ADMIN = { includeAdminDetails: true };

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
    expect((await getStatus(ADMIN, db)).halt).toBeNull();
  });

  it('config_error: 상태 코드와 OpenDART 메시지(dartMessage)와 고정 설명 문구를 돌려주고 키 지문은 노출하지 않는다', async () => {
    await halt();
    const { halt: dto } = await getStatus(ADMIN, db);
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
    expect((await getStatus(ADMIN, db)).halt?.dartMessage).toBeNull();
  });

  it('rate_limited: 재개 시각(until)과 020 코드를 함께 돌려준다', async () => {
    await halt({
      reason: 'rate_limited',
      dartStatus: '020',
      dartMessage: '요청 제한을 초과하였습니다.',
      until: new Date('2026-03-02T15:05:00.000Z'),
    });
    expect((await getStatus(ADMIN, db)).halt).toMatchObject({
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
    expect((await getStatus(ADMIN, db)).halt?.reason).toBe('maintenance');
    clock.advance(60_000);
    expect((await getStatus(ADMIN, db)).halt).toBeNull();
  });

  it('메시지에 키가 들어 있어도 저장 시 마스킹된 값만 돌려준다 (AC30)', async () => {
    const { maskString, registerSecret, clearRegisteredSecrets } =
      await import('@/core/shared/logger');
    registerSecret(KEY);
    try {
      await halt({ dartMessage: maskString(`bad key ${KEY} crtfc_key=${KEY}`) });
      const dto = (await getStatus(ADMIN, db)).halt!;
      expect(JSON.stringify(dto)).not.toContain(KEY);
    } finally {
      clearRegisteredSecrets();
    }
  });
});

describe('getStatus 기본 값', () => {
  it('빈 DB: 마스터 0행, 미구성, 배너 2개', async () => {
    const s = await getStatus(ADMIN, db);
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
    const s = await getStatus(ADMIN, db);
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
    expect((await getBanners(ADMIN, db)).map((b) => b.id)).toContain('master_missing');
    await db.insert(corp).values({ corpCode: '00000001', corpName: '가', stockCode: null });
    expect((await getBanners(ADMIN, db)).map((b) => b.id)).not.toContain('master_missing');
  });

  it('WL14: 관심 회사가 1곳이라도 있으면 workspace_unconfigured 가 사라지고, 모두 제외하면 다시 나타난다', async () => {
    await db.insert(corp).values({ corpCode: '00000001', corpName: '가', stockCode: '000001' });
    const before = (await getBanners(ADMIN, db)).find((b) => b.id === 'workspace_unconfigured');
    expect(before?.message).toBe(
      '관심 회사가 아직 없습니다. 설정 화면에서 관심 회사를 추가하세요.',
    );
    expect(before?.message).not.toMatch(/우리 회사|경쟁사|자사/);
    await addCompany(db, '00000001', { now: NOW, actor: 'admin' });
    expect(await getBanners(ADMIN, db)).toEqual([]);
    await removeCompany(db, '00000001', { now: new Date(NOW.getTime() + 1000), actor: 'admin' });
    expect((await getBanners(ADMIN, db)).map((b) => b.id)).toContain('workspace_unconfigured');
    expect((await getStatus(ADMIN, db)).isConfigured).toBe(false);
  });

  it('config_error halt 는 error 배너로 나온다 (키 미포함)', async () => {
    await db.insert(corp).values({ corpCode: '00000001', corpName: '가', stockCode: '000001' });
    await addCompany(db, '00000001', { now: NOW, actor: 'admin' });
    await halt();
    const banners = await getBanners(ADMIN, db);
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
    expect(await getStatus(ADMIN, db)).toMatchObject({
      llmProvider: 'anthropic',
      llmProviderSource: 'env',
    });
  });

  it('DB 에 저장된 제공자가 env 보다 우선하고 source=db 다', async () => {
    uninstallWebDeps();
    await installWebDeps({ db, clock, llmProvider: 'anthropic' });
    await upsertActiveProvider(db, 'ollama', NOW);
    expect(await getStatus(ADMIN, db)).toMatchObject({
      llmProvider: 'ollama',
      llmProviderSource: 'db',
    });
  });

  it("DB 에 'none'(명시적 비활성)이 저장되면 env 가 openai 여도 none 이다", async () => {
    uninstallWebDeps();
    await installWebDeps({ db, clock, llmProvider: 'openai' });
    await upsertActiveProvider(db, 'none', NOW);
    expect(await getStatus(ADMIN, db)).toMatchObject({
      llmProvider: 'none',
      llmProviderSource: 'db',
    });
  });

  it('env mock 은 저장된 설정이 없을 때만 그대로 보인다', async () => {
    uninstallWebDeps();
    await installWebDeps({ db, clock, llmProvider: 'mock' });
    expect(await getStatus(ADMIN, db)).toMatchObject({
      llmProvider: 'mock',
      llmProviderSource: 'env',
    });
    await upsertActiveProvider(db, 'openai', NOW);
    expect(await getStatus(ADMIN, db)).toMatchObject({
      llmProvider: 'openai',
      llmProviderSource: 'db',
    });
  });

  it('제공자를 바꿔도 오늘 LLM 호출 수(원장)에는 영향이 없다', async () => {
    await upsertActiveProvider(db, 'openai', NOW);
    expect((await getStatus(ADMIN, db)).llmCallsToday).toBe(0);
  });
});

// M6 (ADR-047): 방문자는 항목별 진단 정보를 받지 않는다 — UI 가 아니라 쿼리 계층에서 비운다
describe('getStatus 공개 범위 (M6-1, M6-9)', () => {
  const VISITOR = { includeAdminDetails: false };

  async function seedFailingCompany() {
    await db.insert(corp).values({ corpCode: '00000001', corpName: '가나', stockCode: '000001' });
    await addCompany(db, '00000001', { now: NOW, actor: 'admin' });
    await db.insert(companyPollState).values({
      corpCode: '00000001',
      lastSuccessAt: new Date(NOW.getTime() - 3_600_000),
      lastAttemptAt: NOW,
      lastErrorClass: 'dart_020',
      lastDartStatus: '020',
      consecutiveFailures: 4,
    });
  }

  it('기본값(옵션 없음)은 방문자 형태다 — 안전한 기본값', async () => {
    await halt();
    await seedFailingCompany();
    const s = await getStatus(undefined, db);
    expect(s.adminDetails).toBe(false);
    expect(s.halt?.dartMessage).toBeNull();
    expect(s.companies[0]).toMatchObject({
      lastErrorClass: null,
      lastDartStatus: null,
      lastErrorLabel: null,
    });
    // getBanners 도 기본은 방문자 (설정 안내 배너 없음)
    expect((await getBanners(undefined, db)).map((b) => b.id)).not.toContain('master_missing');
  });

  it('방문자: dartMessage·오류 코드·상태 코드·라벨이 모두 null, 직렬화에도 없다', async () => {
    await halt({ dartMessage: '등록되지 않은 인증키입니다 SENTINEL-MSG' });
    await seedFailingCompany();
    const s = await getStatus(VISITOR, db);
    expect(s.adminDetails).toBe(false);
    expect(s.halt).toEqual({
      reason: 'config_error',
      until: null,
      dartStatus: '010', // 상태 코드와 한국어 안내는 공개
      dartMessage: null,
      message: 'OpenDART 인증키 설정 오류 — 관리자 확인 필요',
    });
    const c = s.companies[0]!;
    expect(c).toMatchObject({
      corpName: '가나',
      lastErrorClass: null,
      lastDartStatus: null,
      lastErrorLabel: null,
      consecutiveFailures: 4, // 상태 배지용 집계는 공개
    });
    const json = JSON.stringify(s);
    expect(json).not.toContain('SENTINEL-MSG');
    expect(json).not.toContain('dart_020');
    expect(json).not.toContain('OpenDART 오류 (상태 코드');
  });

  it('관리자: dartMessage·오류 코드·상태 코드·한국어 라벨을 받는다', async () => {
    await halt({ dartMessage: '등록되지 않은 인증키입니다.' });
    await seedFailingCompany();
    const s = await getStatus(ADMIN, db);
    expect(s.adminDetails).toBe(true);
    expect(s.halt?.dartMessage).toBe('등록되지 않은 인증키입니다.');
    expect(s.companies[0]).toMatchObject({
      lastErrorClass: 'dart_020',
      lastDartStatus: '020',
      lastErrorLabel: 'OpenDART 오류 (상태 코드 020)',
      consecutiveFailures: 4,
    });
  });

  it('M6-6: 모르는 오류 코드는 원문을 괄호로 붙인 라벨 (관리자)', async () => {
    await db.insert(corp).values({ corpCode: '00000001', corpName: '가나', stockCode: '000001' });
    await addCompany(db, '00000001', { now: NOW, actor: 'admin' });
    await db.insert(companyPollState).values({
      corpCode: '00000001',
      lastErrorClass: 'brand_new_code',
      consecutiveFailures: 1,
    });
    const s = await getStatus(ADMIN, db);
    expect(s.companies[0]!.lastErrorLabel).toBe('기타 오류 (brand_new_code)');
  });

  it('집계는 방문자와 관리자가 같다 (호출 수, 상한, 마스터, 회사 수·성공 시각, 배지 값)', async () => {
    await halt({ reason: 'maintenance', dartStatus: '800', dartMessage: '점검' });
    await seedFailingCompany();
    await recordDartCall(db, {
      calledAt: NOW,
      endpoint: 'list.json',
      purpose: 'poll',
      httpStatus: 200,
      dartStatus: '000',
      durationMs: 1,
      errorClass: null,
    });
    const v = await getStatus(VISITOR, db);
    const a = await getStatus(ADMIN, db);
    for (const k of [
      'dartCallsToday',
      'softCap',
      'softCapReached',
      'llmCallsToday',
      'masterRowCount',
      'isConfigured',
      'pipeline',
    ] as const) {
      expect(v[k], k).toEqual(a[k]);
    }
    expect(v.halt).toMatchObject({ reason: 'maintenance', dartStatus: '800' });
    expect(v.companies.map((c) => [c.corpCode, c.lastSuccessAt, c.consecutiveFailures])).toEqual(
      a.companies.map((c) => [c.corpCode, c.lastSuccessAt, c.consecutiveFailures]),
    );
  });

  it('배너 공개 범위: 방문자는 설정 안내 배너가 없고 관리자는 있다 (getStatus.banners 도 같은 규칙)', async () => {
    const v = await getStatus(VISITOR, db);
    const a = await getStatus(ADMIN, db);
    expect(v.banners).toEqual([]);
    expect(a.banners.map((b) => b.id)).toEqual(['master_missing', 'workspace_unconfigured']);
    expect(await getBanners(VISITOR, db)).toEqual([]);
    expect((await getBanners(ADMIN, db)).map((b) => b.id)).toEqual([
      'master_missing',
      'workspace_unconfigured',
    ]);
  });

  it('중단 배너는 방문자도 받는다 (config_error)', async () => {
    await db.insert(corp).values({ corpCode: '00000001', corpName: '가', stockCode: '000001' });
    await addCompany(db, '00000001', { now: NOW, actor: 'admin' });
    await halt();
    expect((await getBanners(VISITOR, db)).map((b) => b.id)).toEqual(['dart_config_error']);
  });
});

// M6-7 (ADR-048): poll_stale — 실제 DB 집계(readPollHealth) + 주입 시계
describe('poll_stale 배너 (M6-7)', () => {
  const MIN = 60_000;
  // 2026-03-02(월) 09:00 KST = 00:00Z 는 피크(10분 간격) → 임계 30분
  async function member(corpCode: string, opts: { done?: boolean; doneAt?: Date } = {}) {
    await db
      .insert(corp)
      .values({ corpCode, corpName: `회사${corpCode}`, stockCode: '000001' })
      .onConflictDoNothing();
    await addCompany(db, corpCode, {
      now: new Date(NOW.getTime() - 24 * 3_600_000),
      actor: 'admin',
    });
    if (opts.done !== false) {
      await db.execute(sql`
        UPDATE workspace_member SET backfill_status = 'done',
          backfill_completed_at = ${opts.doneAt ?? new Date(NOW.getTime() - 24 * 3_600_000)}
        WHERE corp_code = ${corpCode}
      `);
    }
  }
  const success = (corpCode: string, minAgo: number) =>
    db.insert(companyPollState).values({
      corpCode,
      lastSuccessAt: new Date(NOW.getTime() - minAgo * MIN),
      consecutiveFailures: 0,
    });
  const ids = async (admin = false) =>
    (await getBanners({ includeAdminDetails: admin }, db)).map((b) => b.id);

  beforeEach(async () => {
    await db
      .insert(corp)
      .values({ corpCode: '00000099', corpName: '마스터 존재', stockCode: null });
  });

  it('최근 성공(임계 이내)이면 배너 없음, 임계를 넘으면 방문자에게도 poll_stale', async () => {
    await member('00000001');
    await success('00000001', 29);
    expect(await ids()).toEqual([]);
    await db.execute(
      sql`UPDATE company_poll_state SET last_success_at = ${new Date(NOW.getTime() - 31 * MIN)}`,
    );
    expect(await ids()).toEqual(['poll_stale']);
    const [b] = await getBanners(VISITOR_OPTS, db);
    expect(b).toMatchObject({ level: 'warning', href: '/status' });
    expect(b!.detail).toMatch(/^마지막 성공 .* \(KST\)$/);
  });

  it('여러 회사 중 하나라도 최근에 성공했으면 지연이 아니다 (회사별 실패는 배지로 표시)', async () => {
    await member('00000001');
    await member('00000002');
    await success('00000001', 500);
    await success('00000002', 5);
    expect(await ids()).toEqual([]);
  });

  it('백필 중인 회사만 있으면 폴링 대상이 없으므로 배너가 없다', async () => {
    await member('00000001', { done: false });
    await success('00000001', 500);
    expect(await ids()).toEqual([]);
  });

  it('성공 기록이 없으면 가장 이른 백필 완료 시각이 기준이고 상세는 "아직 성공한 수집이 없습니다"', async () => {
    await member('00000001', { doneAt: new Date(NOW.getTime() - 120 * MIN) });
    const [b] = await getBanners(VISITOR_OPTS, db);
    expect(b?.id).toBe('poll_stale');
    expect(b!.detail).toBe('아직 성공한 수집이 없습니다');
    // 백필이 방금 끝났다면 아직 지연이 아니다
    await db.execute(
      sql`UPDATE workspace_member SET backfill_completed_at = ${new Date(NOW.getTime() - 5 * MIN)}`,
    );
    expect(await ids()).toEqual([]);
  });

  it('활성 회사가 없으면 (이전 구성원의 오래된 성공 기록만 있어도) 배너가 없다', async () => {
    await member('00000001');
    await success('00000001', 500);
    await removeCompany(db, '00000001', { now: NOW, actor: 'admin' });
    expect(await ids()).toEqual([]);
  });

  it('제외된 회사의 최근 성공은 활성 대상의 지연을 가리지 않는다 (대상 기준 집계)', async () => {
    await member('00000001');
    await member('00000002');
    await success('00000001', 500);
    await success('00000002', 1);
    await removeCompany(db, '00000002', { now: NOW, actor: 'admin' });
    expect(await ids()).toEqual(['poll_stale']);
  });

  it('중단(halt) 중에는 poll_stale 이 억제된다', async () => {
    await member('00000001');
    await success('00000001', 500);
    await halt({ reason: 'maintenance', dartStatus: '800', dartMessage: null });
    expect(await ids()).toEqual(['dart_maintenance']);
  });

  it('getStatus().banners 에도 같은 규칙으로 들어간다', async () => {
    await member('00000001');
    await success('00000001', 90);
    expect((await getStatus(VISITOR_OPTS, db)).banners.map((b) => b.id)).toEqual(['poll_stale']);
  });

  it('비피크(주말) 간격 60분: 임계 130분 — 90분은 정상, 140분은 지연', async () => {
    clock.set('2026-03-07T03:00:00.000Z'); // 토 12:00 KST
    const now = clock.now();
    await member('00000001');
    await db.insert(companyPollState).values({
      corpCode: '00000001',
      lastSuccessAt: new Date(now.getTime() - 90 * MIN),
      consecutiveFailures: 0,
    });
    expect(await ids()).toEqual([]);
    await db.execute(
      sql`UPDATE company_poll_state SET last_success_at = ${new Date(now.getTime() - 140 * MIN)}`,
    );
    expect(await ids()).toEqual(['poll_stale']);
  });

  it('rate_limited 배너의 "마지막 성공" 은 이전 구성원 포함 전체 최댓값을 유지한다 (기존 의미)', async () => {
    await member('00000001');
    await success('00000001', 200);
    await halt({
      reason: 'rate_limited',
      dartStatus: '020',
      dartMessage: null,
      until: new Date(NOW.getTime() + 3_600_000),
    });
    const [b] = await getBanners(VISITOR_OPTS, db);
    expect(b?.id).toBe('dart_rate_limited');
    expect(b!.detail).toContain('마지막 성공');
  });
});

const VISITOR_OPTS = { includeAdminDetails: false };

// P2-M3: 호출 집계 분리 — llmCallsToday 는 요약(filing_summary)만 (LLM_DAILY_CAP 과 같은 기준), Q&A 는 qaCallsToday / qaDailyCap
describe('getStatus LLM 호출 집계 (P2-M3)', () => {
  const VISITOR = { includeAdminDetails: false };

  it('호출이 없으면 llmCallsToday·qaCallsToday 는 0, 상한은 env 값(기본 50)이다', async () => {
    expect(await getStatus(ADMIN, db)).toMatchObject({
      llmCallsToday: 0,
      llmDailyCap: 50,
      qaCallsToday: 0,
      qaDailyCap: 50,
    });
  });

  it('llmCallsToday 는 filing_summary 만 세고 qaCallsToday 는 qa_answer 만 센다', async () => {
    await seedLlmCalls(db, clock, 3, 'filing_summary');
    await seedLlmCalls(db, clock, 5, 'qa_answer');
    const s = await getStatus(ADMIN, db);
    expect(s.llmCallsToday).toBe(3);
    expect(s.qaCallsToday).toBe(5);
  });

  it('Q&A 호출만 있어도 llmCallsToday 는 0 이다 (요약 상한에 Q&A 가 섞이지 않는다)', async () => {
    await seedLlmCalls(db, clock, 4, 'qa_answer');
    const s = await getStatus(ADMIN, db);
    expect(s.llmCallsToday).toBe(0);
    expect(s.qaCallsToday).toBe(4);
  });

  it('실패·진행 중(pending) 호출도 센다 (상한은 호출 시도 기준)', async () => {
    await seedLlmCalls(db, clock, 1, 'qa_answer', { status: 'failed' });
    await seedLlmCalls(db, clock, 1, 'qa_answer', { status: 'pending' });
    await seedLlmCalls(db, clock, 1, 'qa_answer', { status: 'succeeded' });
    expect((await getStatus(ADMIN, db)).qaCallsToday).toBe(3);
  });

  it('어제(KST) 호출은 오늘 집계에 포함하지 않는다', async () => {
    await seedLlmCalls(db, clock, 2, 'qa_answer');
    await seedLlmCalls(db, clock, 2, 'filing_summary');
    clock.advance(24 * 3_600_000);
    expect(await getStatus(ADMIN, db)).toMatchObject({ llmCallsToday: 0, qaCallsToday: 0 });
  });

  it('QA_DAILY_CAP·LLM_DAILY_CAP 은 서로 독립이다 (qaDailyCap 만 바꿔도 llmDailyCap 은 그대로)', async () => {
    uninstallWebDeps();
    await installWebDeps({ db, clock, qaDailyCap: 9, llmDailyCap: 4 });
    expect(await getStatus(ADMIN, db)).toMatchObject({ qaDailyCap: 9, llmDailyCap: 4 });
    uninstallWebDeps();
    await installWebDeps({ db, clock, qaDailyCap: 0 });
    expect(await getStatus(ADMIN, db)).toMatchObject({ qaDailyCap: 0, llmDailyCap: 50 });
  });

  it('호출 집계는 방문자에게도 같다 (공개 집계, 관리자 상세가 아니다)', async () => {
    await seedLlmCalls(db, clock, 2, 'filing_summary');
    await seedLlmCalls(db, clock, 3, 'qa_answer');
    const v = await getStatus(VISITOR, db);
    const a = await getStatus(ADMIN, db);
    for (const k of ['llmCallsToday', 'llmDailyCap', 'qaCallsToday', 'qaDailyCap'] as const) {
      expect(v[k], k).toEqual(a[k]);
    }
    expect([v.llmCallsToday, v.qaCallsToday]).toEqual([2, 3]);
  });
});
