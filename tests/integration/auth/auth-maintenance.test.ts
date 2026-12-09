// S2/S4: 인증 테이블 정리 — 스케줄러 tick 이 만료 세션과 하루 지난 로그인 시도를 삭제하고,
// clearFailedLoginAttempts(창 / 전체)와 `pnpm auth:clear-throttle` 스크립트로 제한을 비상 해제한다.
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  LOGIN_ATTEMPT_RETENTION_MS,
  LOGIN_WINDOW_MS,
  clearFailedLoginAttempts,
  purgeExpiredSessions,
  purgeOldLoginAttempts,
} from '@/core/auth/maintenance';
import { createCapturedLogger } from '../../support/capture-logger';
import { adminSession, loginAttempt } from '@/db/schema/auth';
import { tick } from '@/worker/scheduler';
import { createFakeClock } from '../../support/clock';
import { createTestDb, getTestDatabaseUrl, truncateAll } from '../../support/db';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-03-02T12:00:00.000Z');
const NOW = clock.now();
const MIN = 60_000;
const HOUR = 60 * MIN;
const at = (deltaMs: number) => new Date(NOW.getTime() + deltaMs);
const hashOf = (n: number) => String(n).padStart(64, '0');

beforeEach(async () => {
  clock.set('2026-03-02T12:00:00.000Z');
  await truncateAll(db);
});
afterAll(async () => close());

async function seedSessions() {
  await db.insert(adminSession).values([
    {
      tokenHash: hashOf(1),
      createdAt: at(-13 * HOUR),
      expiresAt: at(-1 * HOUR),
      lastSeenAt: at(-2 * HOUR),
    }, // 만료
    {
      tokenHash: hashOf(2),
      createdAt: at(-30 * HOUR),
      expiresAt: at(-MIN),
      lastSeenAt: at(-30 * HOUR),
    }, // 만료 직후
    { tokenHash: hashOf(3), createdAt: at(-HOUR), expiresAt: at(11 * HOUR), lastSeenAt: at(-HOUR) }, // 유효
    { tokenHash: hashOf(4), createdAt: at(-HOUR), expiresAt: at(MIN), lastSeenAt: at(-HOUR) }, // 곧 만료(아직 유효)
  ]);
}

async function seedAttempts() {
  await db.insert(loginAttempt).values([
    { ipHash: 'old-fail', attemptedAt: at(-25 * HOUR), success: false },
    { ipHash: 'old-ok', attemptedAt: at(-48 * HOUR), success: true },
    { ipHash: 'day-edge', attemptedAt: at(-LOGIN_ATTEMPT_RETENTION_MS + MIN), success: false }, // 보존 기간 안
    { ipHash: 'recent-fail-a', attemptedAt: at(-5 * MIN), success: false },
    { ipHash: 'recent-fail-b', attemptedAt: at(-1 * MIN), success: false },
    { ipHash: 'recent-ok', attemptedAt: at(-2 * MIN), success: true },
    { ipHash: 'hour-ago-fail', attemptedAt: at(-HOUR), success: false }, // 15분 창 밖, 보존 안
  ]);
}
const attemptNames = async () => (await db.select().from(loginAttempt)).map((r) => r.ipHash).sort();

describe('purgeExpiredSessions / purgeOldLoginAttempts', () => {
  it('만료된 세션만 삭제한다 (경계: 만료 시각이 지난 것)', async () => {
    await seedSessions();
    expect(await purgeExpiredSessions(db, NOW)).toBe(2);
    expect((await db.select().from(adminSession)).map((s) => s.tokenHash).sort()).toEqual([
      hashOf(3),
      hashOf(4),
    ]);
    // 정확히 만료 시각이면 아직 삭제하지 않는다 (expires_at < now)
    expect(await purgeExpiredSessions(db, at(MIN))).toBe(0);
    expect(await purgeExpiredSessions(db, at(MIN + 1))).toBe(1);
  });

  it('하루(24h)가 지난 로그인 시도만 삭제한다 (성공/실패 모두)', async () => {
    await seedAttempts();
    expect(LOGIN_ATTEMPT_RETENTION_MS).toBe(24 * HOUR);
    expect(await purgeOldLoginAttempts(db, NOW)).toBe(2);
    expect(await attemptNames()).toEqual(
      ['day-edge', 'hour-ago-fail', 'recent-fail-a', 'recent-fail-b', 'recent-ok'].sort(),
    );
  });
});

describe('스케줄러 tick 이 인증 테이블을 정리한다 (S4)', () => {
  it('tick 1회로 만료 세션과 하루 지난 시도 기록이 삭제되고 유효한 행은 남는다', async () => {
    await seedSessions();
    await seedAttempts();
    const captured = createCapturedLogger();
    await tick({ db, clock, logger: captured.logger });
    expect((await db.select().from(adminSession)).map((s) => s.tokenHash).sort()).toEqual([
      hashOf(3),
      hashOf(4),
    ]);
    expect(await attemptNames()).not.toContain('old-fail');
    expect(await attemptNames()).not.toContain('old-ok');
    expect(await attemptNames()).toContain('recent-fail-a');
    const log = captured.records.find((r) => r.msg === 'scheduler.purged_auth');
    expect(log).toMatchObject({ sessions: 2, attempts: 2 });
  });

  it('정리할 것이 없으면 로그를 남기지 않고, 다시 실행해도 멱등이다', async () => {
    await db.insert(adminSession).values({
      tokenHash: hashOf(3),
      createdAt: at(-HOUR),
      expiresAt: at(HOUR),
      lastSeenAt: at(-HOUR),
    });
    const captured = createCapturedLogger();
    await tick({ db, clock, logger: captured.logger });
    await tick({ db, clock, logger: captured.logger });
    expect(await db.select().from(adminSession)).toHaveLength(1);
    expect(captured.records.some((r) => r.msg === 'scheduler.purged_auth')).toBe(false);
  });

  it('시계가 지나면 다음 tick 에서 그 시점에 만료된 세션이 정리된다', async () => {
    await seedSessions();
    const captured = createCapturedLogger();
    await tick({ db, clock, logger: captured.logger });
    clock.advance(12 * HOUR); // 세션 3, 4 도 만료
    await tick({ db, clock, logger: captured.logger });
    expect(await db.select().from(adminSession)).toHaveLength(0);
  });
});

describe('clearFailedLoginAttempts (비상 해제)', () => {
  it('기본: 현재 15분 창의 실패 기록만 삭제하고 성공 기록과 창 밖 기록은 남긴다', async () => {
    await seedAttempts();
    expect(LOGIN_WINDOW_MS).toBe(15 * MIN);
    const removed = await clearFailedLoginAttempts(db, { now: NOW });
    expect(removed).toBe(2); // recent-fail-a, recent-fail-b
    expect(await attemptNames()).toEqual(
      ['day-edge', 'hour-ago-fail', 'old-fail', 'old-ok', 'recent-ok'].sort(),
    );
  });

  it('all: 창과 무관하게 모든 실패 기록을 삭제하고 성공 기록은 남긴다', async () => {
    await seedAttempts();
    const removed = await clearFailedLoginAttempts(db, { now: NOW, all: true });
    expect(removed).toBe(5);
    expect(await attemptNames()).toEqual(['old-ok', 'recent-ok']);
  });

  it('지울 것이 없으면 0 이고 세션은 건드리지 않는다', async () => {
    await seedSessions();
    expect(await clearFailedLoginAttempts(db, { now: NOW })).toBe(0);
    expect(await clearFailedLoginAttempts(db, { now: NOW, all: true })).toBe(0);
    expect(await db.select().from(adminSession)).toHaveLength(4);
  });
});

describe('pnpm auth:clear-throttle 스크립트', () => {
  const run = promisify(execFile);
  const script = path.resolve(import.meta.dirname, '../../../scripts/clear-login-throttle.ts');
  const root = path.resolve(import.meta.dirname, '../../..');
  // .env 의 실제 값이 섞이지 않도록 필요한 변수만 넘긴다
  const baseEnv = {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    NODE_ENV: 'test',
  } as const;

  it('기본 실행은 최근 창의 실패 기록을 지우고 삭제 수를 한국어로 출력한다', async () => {
    const now = new Date();
    await db.insert(loginAttempt).values([
      { ipHash: 'direct-a', attemptedAt: now, success: false },
      { ipHash: 'direct-b', attemptedAt: now, success: false },
      { ipHash: 'direct-ok', attemptedAt: now, success: true },
      { ipHash: 'stale', attemptedAt: new Date(now.getTime() - 2 * HOUR), success: false },
    ]);
    const { stdout } = await run('pnpm', ['exec', 'tsx', script], {
      cwd: root,
      env: { ...baseEnv, DATABASE_URL: getTestDatabaseUrl() },
      timeout: 60_000,
    });
    expect(stdout).toContain('2건 삭제');
    expect(await attemptNames()).toEqual(['direct-ok', 'stale']);
  });

  it('--all 은 창 밖의 실패 기록까지 지운다', async () => {
    const now = new Date();
    await db.insert(loginAttempt).values([
      { ipHash: 'direct-a', attemptedAt: now, success: false },
      { ipHash: 'stale', attemptedAt: new Date(now.getTime() - 2 * HOUR), success: false },
      { ipHash: 'direct-ok', attemptedAt: now, success: true },
    ]);
    const { stdout } = await run('pnpm', ['exec', 'tsx', script, '--all'], {
      cwd: root,
      env: { ...baseEnv, DATABASE_URL: getTestDatabaseUrl() },
      timeout: 60_000,
    });
    expect(stdout).toContain('전체 실패 기록 2건 삭제');
    expect(await attemptNames()).toEqual(['direct-ok']);
  });

  it('DATABASE_URL 이 없으면 종료 코드 1 과 안내 메시지', async () => {
    const err = (await run('pnpm', ['exec', 'tsx', script], {
      cwd: root,
      env: baseEnv,
      timeout: 60_000,
    }).catch((e: unknown) => e)) as { code?: number; stderr?: string };
    expect(err.code).toBe(1);
    expect(err.stderr).toContain('DATABASE_URL');
  });
});
