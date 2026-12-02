// M1 이월: 워커 프로세스(SIGTERM/SIGINT) 정상 종료.
// 실제 워커(src/worker/main.ts)를 `node --import tsx` 자식 프로세스로 기동해(tsx 래퍼의 시그널 중계 없이 워커가 직접 시그널을 받는다) 테스트 DB 에 연결한 뒤 시그널을 보낸다.
// - 외부 호출 방지: OPENDART_BASE_URL 은 닫힌 로컬 포트, 인증키는 가짜. 마스터·시장 갱신을 최근 성공으로 시드해
//   스케줄러가 OpenDART 작업을 등록하지 않게 한다. 부모 프로세스의 .env 는 읽지 않는다 (env 를 명시적으로 구성).
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { enqueueJob } from '@/core/jobs/queues';
import { getJob } from '@/core/jobs/queue';
import { createTestDb, getTestDatabaseUrl, truncateAll } from '../../support/db';
import { markMasterAndMarketFresh } from '../../support/ingestion';

const { db, close } = createTestDb();
const ROOT = path.resolve(import.meta.dirname, '../../..');
const FAKE_KEY = 'exampleDartApiKey11111111111111111111111'; // 40자 영숫자 (가짜)

let child: ChildProcessWithoutNullStreams | undefined;

beforeEach(async () => {
  await truncateAll(db);
  await markMasterAndMarketFresh(db, new Date());
});
afterEach(() => {
  if (child && child.exitCode === null) child.kill('SIGKILL');
  child = undefined;
});
afterAll(async () => close());

interface Started {
  lines: string[];
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  waitFor(msg: string, timeoutMs?: number): Promise<void>;
}

function startWorker(): Started {
  const lines: string[] = [];
  child = spawn(process.execPath, ['--import', 'tsx', path.join(ROOT, 'src/worker/main.ts')], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '',
      NODE_ENV: 'test',
      DATABASE_URL: getTestDatabaseUrl(),
      OPENDART_API_KEY: FAKE_KEY,
      OPENDART_BASE_URL: 'http://127.0.0.1:9/api',
      WORKER_TICK_SEC: '1',
      LOG_LEVEL: 'info',
      LLM_PROVIDER: 'none',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  }) as unknown as ChildProcessWithoutNullStreams;
  const onData = (buf: Buffer) => {
    for (const l of buf.toString('utf8').split('\n')) if (l.trim()) lines.push(l);
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child!.once('exit', (code, signal) => resolve({ code, signal }));
  });
  return {
    lines,
    exited,
    async waitFor(msg, timeoutMs = 30_000) {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        if (lines.some((l) => l.includes(`"msg":"${msg}"`))) return;
        if (child!.exitCode !== null) throw new Error(`워커가 먼저 종료됨: ${lines.join('\n')}`);
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error(`로그 대기 시간 초과: ${msg}\n${lines.join('\n')}`);
    },
  };
}

describe('워커 정상 종료', () => {
  it.each(['SIGTERM', 'SIGINT'] as const)(
    '%s 를 받으면 새 작업 클레임을 멈추고 풀을 닫은 뒤 종료 코드 0 으로 끝난다',
    async (signal) => {
      const w = startWorker();
      await w.waitFor('worker.started');
      child!.kill(signal);
      const res = await w.exited;
      expect(res).toEqual({ code: 0, signal: null });
      const msgs = w.lines.map((l) => (JSON.parse(l) as { msg: string }).msg);
      expect(msgs).toContain('worker.stopping');
      expect(msgs).toContain('worker.stopped');
      expect(msgs).not.toContain('worker.stop_failed');
      expect(msgs.indexOf('worker.stopping')).toBeLessThan(msgs.indexOf('worker.stopped'));
      // 가짜 키는 로그에 남지 않는다
      expect(w.lines.join('\n')).not.toContain(FAKE_KEY);
    },
    60_000,
  );

  it('SIGTERM 직후 SIGINT 가 이어져도 종료 처리는 한 번만 수행된다', async () => {
    const w = startWorker();
    await w.waitFor('worker.started');
    child!.kill('SIGTERM');
    child!.kill('SIGINT'); // 종료 진행 중 추가 시그널은 무시된다 (shuttingDown 가드)
    const res = await w.exited;
    expect(res).toEqual({ code: 0, signal: null });
    expect(w.lines.filter((l) => l.includes('"msg":"worker.stopping"'))).toHaveLength(1);
  }, 60_000);

  it('실행 중인 작업이 있으면 끝날 때까지 기다리고 작업이 정상 완료된 뒤 종료한다', async () => {
    // OpenDART 호출 없이 끝나는 backfill 작업: 존재하지 않는 구성원 → no-op 성공
    const { id } = await enqueueJob(
      db,
      'backfill.company',
      { corpCode: '00000001', memberId: 999 },
      { now: new Date() },
    );
    const w = startWorker();
    await w.waitFor('worker.started');
    // 작업이 처리될 때까지 대기 후 종료 (클레임된 작업은 정상 종료 경로에서 완료 상태로 남는다)
    const start = Date.now();
    while (Date.now() - start < 30_000) {
      if ((await getJob(db, id!))?.status === 'succeeded') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect((await getJob(db, id!))?.status).toBe('succeeded');
    child!.kill('SIGTERM');
    expect((await w.exited).code).toBe(0);
    expect((await getJob(db, id!))?.status).toBe('succeeded');
  }, 90_000);
});
