// AC3 / WL15 / 데모 시드: 고정 마스터 픽스처에서 6개 시드(역할 구분 없음)를 상장사 정확 이름으로 해석
import { isNull } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { syncCorpMasterFromZip } from '@/core/master/sync';
import { noopLogger } from '@/core/shared/logger';
import { seedDemoWorkspace, DEMO_SEED } from '@/core/workspace/demo-seed';
import { addCompany } from '@/core/workspace/service';
import { corp } from '@/db/schema/master';
import { jobs } from '@/db/schema/ops';
import { workspaceMember } from '@/db/schema/workspace';
import { createFakeClock } from '../../support/clock';
import { DEMO_CORP_CODES, buildCorpCodeZip, demoMasterRows } from '../../support/corp-zip';
import { createTestDb, truncateAll } from '../../support/db';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-03-02T00:00:00.000Z');
const ctx = () => ({ now: clock.now(), actor: 'admin' });

beforeEach(async () => {
  clock.set('2026-03-02T00:00:00.000Z');
  await truncateAll(db);
});
afterAll(async () => close());

const loadMaster = (rows = demoMasterRows()) =>
  syncCorpMasterFromZip({ db, clock, logger: noopLogger }, buildCorpCodeZip(rows));
const activeMembers = () =>
  db
    .select()
    .from(workspaceMember)
    .where(isNull(workspaceMember.effectiveTo))
    .orderBy(workspaceMember.id);
const queued = () => db.select().from(jobs).orderBy(jobs.id);

describe('demo seed', () => {
  it('고정 마스터에서 6개 시드를 모두 해석한다 (역할 없음, {name, corpCode} 만 반환)', async () => {
    await loadMaster();
    const res = await seedDemoWorkspace(db, ctx());
    expect(res.unresolved).toEqual([]);
    expect(res.resolved).toEqual([
      { name: '엘앤에프', corpCode: '00398701' },
      { name: '에코프로비엠', corpCode: '01160363' },
      { name: '포스코퓨처엠', corpCode: '00155276' },
      { name: '코스모신소재', corpCode: '00129989' },
      { name: '에코프로', corpCode: '00536541' },
      { name: 'LG화학', corpCode: '00356361' },
    ]);
    for (const r of res.resolved) expect(r).not.toHaveProperty('role');
    expect([...DEMO_SEED]).toEqual(DEMO_CORP_CODES.map((c) => c.name));

    const members = await activeMembers();
    expect(members).toHaveLength(6);
    expect(members.map((m) => m.corpCode)).toEqual(DEMO_CORP_CODES.map((c) => c.code));
    // 사용자 결정 4: 6곳 모두 대량보유 알림 기본값(꺼짐), 특별한 한 곳 없음
    expect(members.every((m) => m.largeHoldingAlert === false)).toBe(true);
    // 함정 데이터(같은 이름의 비상장사, 이름이 비슷한 상장사)는 선택되지 않는다
    expect(members.map((m) => m.corpCode)).not.toContain('00000111');
    expect(members.map((m) => m.corpCode)).not.toContain('00000112');
    expect(members.map((m) => m.corpCode)).not.toContain('00000114');
  });

  it('구성원마다 backfill.company 작업이 dedupe 키와 함께 등록된다', async () => {
    await loadMaster();
    await seedDemoWorkspace(db, ctx());
    const members = await activeMembers();
    const q = await queued();
    expect(q.map((j) => j.queue)).toEqual(Array(6).fill('backfill.company'));
    expect(q.map((j) => j.dedupeKey).sort()).toEqual(members.map((m) => `backfill:${m.id}`).sort());
    expect(members.every((m) => m.backfillStatus === 'pending')).toBe(true);
  });

  it('이미 구성원이 있으면 409 workspace_not_empty, 구성은 그대로', async () => {
    await loadMaster();
    await seedDemoWorkspace(db, ctx());
    const before = [await activeMembers(), await queued()];
    await expect(seedDemoWorkspace(db, ctx())).rejects.toMatchObject({
      code: 'workspace_not_empty',
      status: 409,
    });
    expect([await activeMembers(), await queued()]).toEqual(before);
  });

  it('관심 회사가 한 곳만 있어도 workspace_not_empty', async () => {
    await loadMaster();
    await addCompany(db, '00129989', ctx());
    await expect(seedDemoWorkspace(db, ctx())).rejects.toMatchObject({
      code: 'workspace_not_empty',
    });
    expect(await activeMembers()).toHaveLength(1);
  });

  it('마스터가 비어 있으면 412 master_empty', async () => {
    await expect(seedDemoWorkspace(db, ctx())).rejects.toMatchObject({
      code: 'master_empty',
      status: 412,
    });
    expect(await activeMembers()).toHaveLength(0);
    expect(await queued()).toHaveLength(0);
  });

  it('활성 구성원이 0이면 과거 이력(종료된 구성원)이 있어도 실행된다', async () => {
    await loadMaster();
    const { memberId } = await addCompany(db, '00129989', ctx());
    await db.update(workspaceMember).set({ effectiveTo: new Date(clock.now().getTime() + 1000) });
    clock.advance(2000);
    const res = await seedDemoWorkspace(db, ctx());
    expect(res.resolved).toHaveLength(6);
    expect((await activeMembers()).map((m) => m.id)).not.toContain(memberId);
  });

  it('해석할 수 없는 이름은 건너뛰고 후보와 함께 not_found 로 보고한다 (나머지는 구성)', async () => {
    const rows = demoMasterRows().filter((r) => r.corpName !== 'LG화학');
    await loadMaster(rows);
    const res = await seedDemoWorkspace(db, ctx());
    expect(res.resolved).toHaveLength(5);
    expect(res.unresolved).toHaveLength(1);
    expect(res.unresolved[0]).toMatchObject({ name: 'LG화학', reason: 'not_found' });
    expect(res.unresolved[0]!.candidates.map((c) => c.corpName)).toContain('LG화학우');
    expect(await activeMembers()).toHaveLength(5);
  });

  it('상장사 이름이 중복되면 ambiguous 로 보고하고 선택하지 않는다', async () => {
    await loadMaster([
      ...demoMasterRows(),
      { corpCode: '00000200', corpName: '코스모신소재', stockCode: '888888' },
    ]);
    const res = await seedDemoWorkspace(db, ctx());
    const amb = res.unresolved.find((u) => u.name === '코스모신소재')!;
    expect(amb.reason).toBe('ambiguous');
    expect(amb.candidates.map((c) => c.corpCode).sort()).toEqual(['00129989', '00000200'].sort());
    expect((await activeMembers()).map((m) => m.corpCode)).not.toContain('00129989');
    expect((await activeMembers()).map((m) => m.corpCode)).not.toContain('00000200');
  });

  it('첫 번째 시드 회사가 해석되지 않아도 나머지는 그대로 관심 회사로 구성된다 (특별한 회사 없음)', async () => {
    await loadMaster(demoMasterRows().filter((r) => r.corpName !== '엘앤에프' || !r.stockCode));
    const res = await seedDemoWorkspace(db, ctx());
    expect(res.unresolved.map((u) => u.name)).toEqual(['엘앤에프']);
    const members = await activeMembers();
    expect(members).toHaveLength(5);
    expect(members.every((m) => m.largeHoldingAlert === false)).toBe(true);
  });

  it('시드 목록이 11곳을 넘으면 11곳까지만 등록한다 (한도)', async () => {
    await loadMaster([
      ...demoMasterRows(),
      ...Array.from({ length: 8 }, (_, i) => ({
        corpCode: String(900 + i).padStart(8, '0'),
        corpName: `추가상장${i}`,
        stockCode: String(700_000 + i),
      })),
    ]);
    const seed = [...DEMO_SEED, ...Array.from({ length: 8 }, (_, i) => `추가상장${i}`)];
    expect(seed).toHaveLength(14);
    const res = await seedDemoWorkspace(db, ctx(), seed);
    expect(res.resolved).toHaveLength(11);
    expect(await activeMembers()).toHaveLength(11);
  });

  it('비상장사만 이름이 같을 때는 상장사가 아니므로 not_found', async () => {
    await loadMaster([{ corpCode: '00000111', corpName: '엘앤에프' }]);
    const res = await seedDemoWorkspace(db, ctx());
    expect(res.unresolved.find((u) => u.name === '엘앤에프')).toMatchObject({
      reason: 'not_found',
      candidates: [],
    });
    expect(await activeMembers()).toHaveLength(0);
  });

  it('마스터에 corp 행이 있다는 사실만으로 master_empty 가 아니다 (행 수 기준)', async () => {
    await db.insert(corp).values({ corpCode: '00000001', corpName: '아무회사' });
    const res = await seedDemoWorkspace(db, ctx());
    expect(res.resolved).toEqual([]);
    expect(res.unresolved).toHaveLength(6);
  });
});
