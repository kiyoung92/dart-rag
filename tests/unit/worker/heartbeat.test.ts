// #120: 워커 생존 신호 파일 — ISO 시각 기록, 실패해도 예외 없음, 경고는 연속 실패 구간마다 한 번
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHeartbeat, writeHeartbeat } from '@/worker/heartbeat';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'dart-heartbeat-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('writeHeartbeat', () => {
  it('현재 시각을 ISO 8601 과 개행으로 쓰고 true 를 돌려준다', async () => {
    const file = path.join(dir, 'hb');
    const now = new Date('2026-12-17T01:02:03.456Z');
    await expect(writeHeartbeat(file, now)).resolves.toBe(true);
    expect(await readFile(file, 'utf8')).toBe('2026-12-17T01:02:03.456Z\n');
  });

  it('다시 쓰면 덮어쓰고 수정 시각이 갱신된다', async () => {
    const file = path.join(dir, 'hb');
    await writeHeartbeat(file, new Date('2026-12-17T00:00:00.000Z'));
    const before = (await stat(file)).mtimeMs;
    await new Promise((r) => setTimeout(r, 15));
    await writeHeartbeat(file, new Date('2026-12-17T00:00:30.000Z'));
    expect(await readFile(file, 'utf8')).toBe('2026-12-17T00:00:30.000Z\n');
    expect((await stat(file)).mtimeMs).toBeGreaterThan(before);
  });

  it('쓸 수 없는 경로(없는 디렉터리)는 예외 없이 false', async () => {
    const file = path.join(dir, 'missing', 'hb');
    await expect(writeHeartbeat(file, new Date())).resolves.toBe(false);
  });
});

describe('createHeartbeat', () => {
  const logger = () => ({ warn: vi.fn() });

  it('성공하면 경고하지 않는다', async () => {
    const log = logger();
    const file = path.join(dir, 'hb');
    await createHeartbeat(file, log)(new Date('2026-12-17T00:00:00.000Z'));
    expect(log.warn).not.toHaveBeenCalled();
    expect(await readFile(file, 'utf8')).toBe('2026-12-17T00:00:00.000Z\n');
  });

  it('연속 실패해도 예외 없이 경고는 한 번만 남기고, 경로만 기록한다', async () => {
    const log = logger();
    const file = path.join(dir, 'missing', 'hb');
    const beat = createHeartbeat(file, log);
    await beat(new Date());
    await beat(new Date());
    await beat(new Date());
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith('worker.heartbeat_write_failed', { path: file });
  });

  it('성공하면 경고 상태를 초기화해서 다음 실패 구간에서 다시 한 번 경고한다', async () => {
    const log = logger();
    const missing = path.join(dir, 'sub');
    const file = path.join(missing, 'hb');
    const beat = createHeartbeat(file, log);
    await beat(new Date()); // 실패 → 경고 1
    const { mkdir } = await import('node:fs/promises');
    await mkdir(missing);
    await beat(new Date()); // 성공 → 초기화
    expect(log.warn).toHaveBeenCalledTimes(1);
    await rm(missing, { recursive: true, force: true });
    await beat(new Date()); // 다시 실패 → 경고 2
    await beat(new Date());
    expect(log.warn).toHaveBeenCalledTimes(2);
  });
});
