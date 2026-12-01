// C5: 서버 기동 시 웹 env 검증 (src/instrumentation.ts). 잘못된 설정이면 값을 노출하지 않고 프로세스를 종료한다.
// 또한 TRUSTED_PROXY_HOPS env 스키마.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseWebEnv, webEnvSchema, workerEnvSchema, resetEnvCache } from '@/core/config/env';
import { ConfigError } from '@/core/shared/errors';
import { register } from '@/instrumentation';
import { validateWebEnvAtBoot } from '@/instrumentation-node';
import { getAdminPasswordHash, SESSION_SECRET } from '../../support/web';

let exitSpy: ReturnType<typeof vi.spyOn>;
let errorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  resetEnvCache();
  exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code})`);
  }) as never);
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

async function stubValidWebEnv(over: Record<string, string> = {}) {
  vi.stubEnv('DATABASE_URL', 'postgres://dart:pw-do-not-leak@localhost:54339/dart_api_test');
  vi.stubEnv('ADMIN_USERNAME', 'admin');
  vi.stubEnv('ADMIN_PASSWORD_HASH', await getAdminPasswordHash());
  vi.stubEnv('SESSION_SECRET', SESSION_SECRET);
  for (const [k, v] of Object.entries(over)) vi.stubEnv(k, v);
}

describe('validateWebEnvAtBoot', () => {
  it('올바른 env 이면 아무 일도 하지 않는다', async () => {
    await stubValidWebEnv();
    expect(() => validateWebEnvAtBoot()).not.toThrow();
    expect(exitSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('잘못된 ADMIN_PASSWORD_HASH 는 exit(1) 이고 메시지에 키 이름만 있고 값은 없다', async () => {
    const bad = 'my-plaintext-admin-password-123';
    await stubValidWebEnv({ ADMIN_PASSWORD_HASH: bad });
    expect(() => validateWebEnvAtBoot()).toThrow('process.exit(1)');
    expect(exitSpy).toHaveBeenCalledWith(1);
    const printed = errorSpy.mock.calls.map((c: unknown[]) => c.join(' ')).join('\n');
    expect(printed).toContain('ADMIN_PASSWORD_HASH');
    expect(printed).not.toContain(bad);
    expect(printed).not.toContain('pw-do-not-leak');
  });

  it('SESSION_SECRET 이 짧으면 exit(1), 값은 출력하지 않는다', async () => {
    await stubValidWebEnv({ SESSION_SECRET: 'too-short-secret' });
    expect(() => validateWebEnvAtBoot()).toThrow('process.exit(1)');
    expect(errorSpy.mock.calls.map((c: unknown[]) => c.join(' ')).join('\n')).not.toContain(
      'too-short-secret',
    );
  });

  it('필수 변수가 없으면 exit(1)', () => {
    vi.stubEnv('DATABASE_URL', '');
    vi.stubEnv('ADMIN_USERNAME', '');
    vi.stubEnv('ADMIN_PASSWORD_HASH', '');
    vi.stubEnv('SESSION_SECRET', '');
    expect(() => validateWebEnvAtBoot()).toThrow('process.exit(1)');
  });
});

describe('register (Next instrumentation 훅)', () => {
  it('Node.js 런타임에서는 검증하고 잘못되면 종료한다', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    vi.stubEnv('NEXT_PHASE', 'phase-production-server');
    await stubValidWebEnv({ ADMIN_PASSWORD_HASH: 'broken' });
    await expect(register()).rejects.toThrow('process.exit(1)');
  });

  it('Node.js 런타임 + 올바른 env 이면 정상 반환', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    vi.stubEnv('NEXT_PHASE', 'phase-production-server');
    await stubValidWebEnv();
    await expect(register()).resolves.toBeUndefined();
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('next build 단계에서는 런타임 env 가 없어도 검증하지 않는다', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    vi.stubEnv('NEXT_PHASE', 'phase-production-build');
    vi.stubEnv('ADMIN_PASSWORD_HASH', '');
    vi.stubEnv('SESSION_SECRET', '');
    await expect(register()).resolves.toBeUndefined();
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('Edge 런타임에서는 검증하지 않는다', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'edge');
    vi.stubEnv('ADMIN_PASSWORD_HASH', '');
    await expect(register()).resolves.toBeUndefined();
    expect(exitSpy).not.toHaveBeenCalled();
  });
});

describe('TRUSTED_PROXY_HOPS', () => {
  const base = async () => ({
    DATABASE_URL: 'postgres://dart:pw@localhost:54339/dart_api_test',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD_HASH: await getAdminPasswordHash(),
    SESSION_SECRET,
  });

  it('기본값 0, 빈 문자열도 0', async () => {
    expect(parseWebEnv(await base()).TRUSTED_PROXY_HOPS).toBe(0);
    expect(parseWebEnv({ ...(await base()), TRUSTED_PROXY_HOPS: '' }).TRUSTED_PROXY_HOPS).toBe(0);
  });

  it('0~10 정수만 허용하고 문자열 숫자를 변환한다', async () => {
    expect(parseWebEnv({ ...(await base()), TRUSTED_PROXY_HOPS: '2' }).TRUSTED_PROXY_HOPS).toBe(2);
    expect(parseWebEnv({ ...(await base()), TRUSTED_PROXY_HOPS: '10' }).TRUSTED_PROXY_HOPS).toBe(
      10,
    );
    const source = await base();
    for (const bad of ['-1', '11', '1.5', 'abc']) {
      expect(() => parseWebEnv({ ...source, TRUSTED_PROXY_HOPS: bad })).toThrow(ConfigError);
    }
  });

  it('웹 스키마에만 있고 워커 스키마에는 없다', () => {
    expect(Object.keys(webEnvSchema.shape)).toContain('TRUSTED_PROXY_HOPS');
    expect(Object.keys(workerEnvSchema.shape)).not.toContain('TRUSTED_PROXY_HOPS');
  });
});
