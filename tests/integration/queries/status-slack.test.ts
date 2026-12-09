// M4-17 (D8): 상태 화면의 Slack 섹션 — 워커 보고(system_state), 상태별 건수, 결과 불명/실패 최근 항목
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { reportSlackNotifyState } from '@/core/notifications/state';
import { systemState } from '@/db/schema/ops';
import { corp } from '@/db/schema/master';
import { DELIVERY_STATUS_LABELS, SLACK_ERROR_LABELS, slackErrorLabel } from '@/server/contracts';
import { getBanners, getStatus } from '@/server/queries/status';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { seedAlert, seedDelivery, WEBHOOK_URL } from '../../support/slack';
import { installWebDeps, uninstallWebDeps } from '../../support/web';

// M6: 상태·배너 읽기는 기본이 방문자 형태라 관리자 상세(진단 정보·설정 배너)가 필요한 단언은 관리자 옵션으로 호출한다
const ADMIN = { includeAdminDetails: true };

const { db, close } = createTestDb();
const clock = createFakeClock('2026-12-04T01:00:00.000Z');
const MIN = 60_000;

beforeEach(async () => {
  clock.set('2026-12-04T01:00:00.000Z');
  await truncateAll(db);
  await installWebDeps({ db, clock });
});
afterEach(() => uninstallWebDeps());
afterAll(async () => close());

const at = (minAgo: number) => new Date(clock.now().getTime() - minAgo * MIN);

describe('getStatus().slack: 사용 여부 (워커 보고)', () => {
  it('워커가 보고한 적이 없으면 enabled/reportedAt 은 null ("워커 보고 없음"), slackEnabled 도 null', async () => {
    const s = await getStatus(ADMIN, db);
    expect(s.slack.enabled).toBeNull();
    expect(s.slack.reportedAt).toBeNull();
    expect(s.slackEnabled).toBeNull();
  });

  it('워커가 enabled=true 로 보고하면 true, reportedAt 은 ISO 시각', async () => {
    await reportSlackNotifyState(db, { enabled: true, maxRetries: 3, now: at(5) });
    const s = await getStatus(ADMIN, db);
    expect(s.slack.enabled).toBe(true);
    expect(s.slack.reportedAt).toBe(at(5).toISOString());
    expect(s.slackEnabled).toBe(true);
  });

  it('enabled=false 보고는 false (웹훅 미설정). 나중 보고가 덮어쓴다', async () => {
    await reportSlackNotifyState(db, { enabled: true, maxRetries: 3, now: at(10) });
    await reportSlackNotifyState(db, { enabled: false, maxRetries: 3, now: at(1) });
    const s = await getStatus(ADMIN, db);
    expect(s.slack.enabled).toBe(false);
    expect(s.slackEnabled).toBe(false);
    expect(s.slack.reportedAt).toBe(at(1).toISOString());
  });

  it('보고 값이 깨져 있으면 "보고 없음" 으로 취급한다 (null)', async () => {
    await db
      .insert(systemState)
      .values({ key: 'slack_notify', value: { enabled: 'yes' }, updatedAt: clock.now() });
    const s = await getStatus(ADMIN, db);
    expect(s.slack.enabled).toBeNull();
    expect(s.slack.reportedAt).toBeNull();
  });

  it('워커 보고(system_state)에 웹훅 URL 이 저장되지 않는다', async () => {
    await reportSlackNotifyState(db, { enabled: true, maxRetries: 3, now: clock.now() });
    const rows = await db.select().from(systemState);
    const json = JSON.stringify(rows);
    expect(json).not.toContain(WEBHOOK_URL);
    expect(json).not.toContain('hooks');
    expect(rows.find((r) => r.key === 'slack_notify')!.value).toEqual({
      enabled: true,
      maxRetries: 3,
      reportedAt: clock.now().toISOString(),
    });
  });

  it('Slack 미설정은 전역 배너를 만들지 않는다 (상태 화면에서만 표시)', async () => {
    await reportSlackNotifyState(db, { enabled: false, maxRetries: 3, now: clock.now() });
    const s = await getStatus(ADMIN, db);
    expect(s.banners.map((b) => b.id)).not.toContain('slack_disabled');
    expect((await getBanners(ADMIN, db)).map((b) => b.id)).not.toContain('slack_disabled');
  });
});

describe('getStatus().slack: 상태별 건수', () => {
  it('전송 행이 없으면 모든 키가 0 으로 채워진다 (여섯 상태 모두)', async () => {
    expect((await getStatus(ADMIN, db)).slack.counts).toEqual({
      pending: 0,
      sending: 0,
      sent: 0,
      failed: 0,
      unknown: 0,
      skipped: 0,
    });
  });

  it('상태별로 센다', async () => {
    const plan: Array<[Parameters<typeof seedDelivery>[2]['status'], number]> = [
      ['pending', 2],
      ['sending', 1],
      ['sent', 3],
      ['failed', 1],
      ['unknown', 2],
      ['skipped', 4],
    ];
    for (const [status, n] of plan) {
      for (let i = 0; i < n; i++) {
        const a = await seedAlert(db, clock);
        await seedDelivery(db, a.alertId, { status, attempts: 1, updatedAt: at(1) });
      }
    }
    expect((await getStatus(ADMIN, db)).slack.counts).toEqual({
      pending: 2,
      sending: 1,
      sent: 3,
      failed: 1,
      unknown: 2,
      skipped: 4,
    });
  });

  it('M4 이전 알림(전송 행 없음)은 어느 건수에도 들어가지 않는다', async () => {
    await seedAlert(db, clock);
    const counts = (await getStatus(ADMIN, db)).slack.counts;
    expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(0);
  });
});

describe('getStatus().slack.recentIssues: 결과 불명/실패', () => {
  it('unknown/failed 만, updated_at 내림차순, 회사명·보고서명·접수번호·한국어 사유 라벨 포함', async () => {
    await db
      .insert(corp)
      .values({ corpCode: '00000001', corpName: '엘앤에프', stockCode: '066970' });
    const old = await seedAlert(db, clock, {
      corpCode: '00000001',
      reportNm: '주요사항보고서(유상증자결정)',
    });
    const mid = await seedAlert(db, clock, {
      corpCode: '00000001',
      reportNm: '[기재정정]주요사항보고서(회사합병결정)',
    });
    const sent = await seedAlert(db, clock);
    const skipped = await seedAlert(db, clock);
    const pending = await seedAlert(db, clock);
    await seedDelivery(db, old.alertId, {
      status: 'failed',
      attempts: 1,
      lastError: 'http_404:no_service',
      updatedAt: at(30),
    });
    await seedDelivery(db, mid.alertId, {
      status: 'unknown',
      attempts: 1,
      lastError: 'timeout',
      updatedAt: at(5),
    });
    await seedDelivery(db, sent.alertId, { status: 'sent', attempts: 1, updatedAt: at(1) });
    await seedDelivery(db, skipped.alertId, {
      status: 'skipped',
      lastError: 'webhook_unset',
      updatedAt: at(1),
    });
    await seedDelivery(db, pending.alertId, { status: 'pending', updatedAt: at(1) });

    const { recentIssues } = (await getStatus(ADMIN, db)).slack;
    expect(recentIssues).toEqual([
      {
        alertId: mid.alertId,
        rceptNo: mid.rceptNo,
        corpName: '엘앤에프',
        // 보고서명은 정규화된 표시용 이름이다 (정정 접두 [기재정정] 유지)
        reportNm: '[기재정정]주요사항보고서(회사합병결정)',
        status: 'unknown',
        lastError: 'timeout',
        lastErrorLabel: SLACK_ERROR_LABELS.timeout,
        updatedAt: at(5).toISOString(),
      },
      {
        alertId: old.alertId,
        rceptNo: old.rceptNo,
        corpName: '엘앤에프',
        reportNm: '주요사항보고서(유상증자결정)',
        status: 'failed',
        lastError: 'http_404:no_service',
        lastErrorLabel: 'Slack 응답 오류 (HTTP 404, no_service)',
        updatedAt: at(30).toISOString(),
      },
    ]);
  });

  it('최대 10건만, 가장 최근 것부터', async () => {
    const ids: number[] = [];
    for (let i = 0; i < 13; i++) {
      const a = await seedAlert(db, clock);
      await seedDelivery(db, a.alertId, {
        status: i % 2 ? 'failed' : 'unknown',
        attempts: 1,
        lastError: 'timeout',
        updatedAt: at(100 - i),
      });
      ids.push(a.alertId);
    }
    const { recentIssues, counts } = (await getStatus(ADMIN, db)).slack;
    expect(recentIssues).toHaveLength(10);
    expect(recentIssues.map((r) => r.alertId)).toEqual(ids.slice(3).reverse());
    expect(counts.failed + counts.unknown).toBe(13); // 건수는 전체
  });

  it('문제 항목이 없으면 빈 배열', async () => {
    const a = await seedAlert(db, clock);
    await seedDelivery(db, a.alertId, { status: 'sent', attempts: 1, updatedAt: clock.now() });
    expect((await getStatus(ADMIN, db)).slack.recentIssues).toEqual([]);
  });

  it('last_error 가 비어 있어도 항목은 나오고 라벨은 빈 문자열', async () => {
    const a = await seedAlert(db, clock);
    await seedDelivery(db, a.alertId, {
      status: 'unknown',
      attempts: 1,
      lastError: null,
      updatedAt: clock.now(),
    });
    expect((await getStatus(ADMIN, db)).slack.recentIssues[0]).toMatchObject({
      lastError: null,
      lastErrorLabel: '',
    });
  });
});

describe('slackErrorLabel / 라벨 상수 (순수)', () => {
  it.each([
    ['http_500', 'Slack 응답 오류 (HTTP 500)'],
    ['http_404:no_service', 'Slack 응답 오류 (HTTP 404, no_service)'],
    ['network:ECONNRESET', '네트워크 오류 (ECONNRESET)'],
    ['network:UNKNOWN', '네트워크 오류 (UNKNOWN)'],
    ['timeout', SLACK_ERROR_LABELS.timeout],
    ['aborted', SLACK_ERROR_LABELS.aborted],
    ['lease_expired', SLACK_ERROR_LABELS.lease_expired],
    ['job_exhausted', SLACK_ERROR_LABELS.job_exhausted],
    ['retries_exhausted', SLACK_ERROR_LABELS.retries_exhausted],
    ['webhook_unset', SLACK_ERROR_LABELS.webhook_unset],
  ])('%s → %s', (code, label) => {
    expect(slackErrorLabel(code)).toBe(label);
  });

  it('알 수 없는 형식은 "알 수 없는 오류", 비어 있으면 빈 문자열 — 원문(URL 등)을 라벨에 되풀이하지 않는다', () => {
    expect(slackErrorLabel(null)).toBe('');
    expect(slackErrorLabel('')).toBe('');
    for (const bad of [
      'https://hooks.slack.com/services/T/B/x',
      'http_5000',
      'network:lower',
      'http',
      'network',
      '__proto__',
      'constructor',
    ]) {
      expect(slackErrorLabel(bad), bad).toBe(SLACK_ERROR_LABELS.unknown);
    }
  });

  it('상태 라벨은 여섯 상태 모두 한국어이고 결과 불명은 재전송 안 함을 밝힌다', () => {
    expect(Object.keys(DELIVERY_STATUS_LABELS).sort()).toEqual([
      'failed',
      'pending',
      'sending',
      'sent',
      'skipped',
      'unknown',
    ]);
    expect(DELIVERY_STATUS_LABELS.unknown).toContain('재전송 안 함');
  });
});

// M6-9 (ADR-047): 최근 문제 항목은 관리자 전용 — 방문자에게는 조회하지 않고 빈 배열, 건수·사용 여부는 공개
describe('getStatus().slack 공개 범위 (M6-9)', () => {
  const VISITOR = { includeAdminDetails: false };

  async function seedIssues() {
    await reportSlackNotifyState(db, { enabled: true, maxRetries: 3, now: at(2) });
    await db
      .insert(corp)
      .values({ corpCode: '00000001', corpName: '비밀회사명', stockCode: '066970' });
    const f = await seedAlert(db, clock, {
      corpCode: '00000001',
      reportNm: '주요사항보고서(유상증자결정)',
    });
    const u = await seedAlert(db, clock, { corpCode: '00000001' });
    const s = await seedAlert(db, clock);
    await seedDelivery(db, f.alertId, {
      status: 'failed',
      attempts: 1,
      lastError: 'http_404:no_service',
      updatedAt: at(3),
    });
    await seedDelivery(db, u.alertId, {
      status: 'unknown',
      attempts: 1,
      lastError: 'timeout',
      updatedAt: at(2),
    });
    await seedDelivery(db, s.alertId, { status: 'sent', attempts: 1, updatedAt: at(1) });
    return { f, u };
  }

  it('방문자: recentIssues 는 비어 있고 건수·사용 여부·보고 시각은 그대로 공개된다', async () => {
    await seedIssues();
    const { slack } = await getStatus(VISITOR, db);
    expect(slack.recentIssues).toEqual([]);
    expect(slack.enabled).toBe(true);
    expect(slack.reportedAt).toBe(at(2).toISOString());
    expect(slack.counts).toMatchObject({ failed: 1, unknown: 1, sent: 1 });
  });

  it('기본값(옵션 없음)도 방문자 형태다', async () => {
    await seedIssues();
    expect((await getStatus(undefined, db)).slack.recentIssues).toEqual([]);
  });

  it('방문자 응답 어디에도 회사명·접수번호·사유 코드·사유 라벨이 없다 (직렬화 전체 검사)', async () => {
    const { f, u } = await seedIssues();
    const json = JSON.stringify(await getStatus(VISITOR, db));
    for (const needle of [
      '비밀회사명',
      f.rceptNo,
      u.rceptNo,
      'http_404',
      'no_service',
      SLACK_ERROR_LABELS.timeout,
      '주요사항보고서(유상증자결정)',
    ]) {
      expect(json, needle).not.toContain(needle);
    }
  });

  it('관리자: 같은 데이터에서 문제 항목 2건을 받는다 (방문자와 건수는 같다)', async () => {
    await seedIssues();
    const admin = (await getStatus(ADMIN, db)).slack;
    const visitor = (await getStatus(VISITOR, db)).slack;
    expect(admin.recentIssues.map((i) => i.status).sort()).toEqual(['failed', 'unknown']);
    expect(admin.counts).toEqual(visitor.counts);
    expect(admin.enabled).toBe(visitor.enabled);
  });
});
