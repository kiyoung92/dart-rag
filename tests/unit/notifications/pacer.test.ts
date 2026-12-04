// M4-8 (D2): Slack 전송 간격 조절기 — 가짜 시계·sleep 으로 ≥1100ms 간격을 검증한다.
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SLACK_MIN_INTERVAL_MS,
  SlackPacerAbortedError,
  createSlackPacer,
  noopSlackPacer,
} from '@/core/notifications/pacer';
import { createFakeClock } from '../../support/clock';

/** 실제로 기다리지 않고 sleep 이 호출되면 시계를 앞으로 보내는 sleep (기록용 포함) */
function harness(minIntervalMs?: number) {
  const clock = createFakeClock('2026-03-02T00:00:00.000Z');
  const sleeps: number[] = [];
  const pacer = createSlackPacer({
    clock,
    ...(minIntervalMs !== undefined ? { minIntervalMs } : {}),
    sleep: async (ms) => {
      sleeps.push(ms);
      clock.advance(ms);
    },
  });
  /** wait 가 풀린 시각(ms) */
  const sendAt = async (signal?: AbortSignal) => {
    await pacer.wait(signal);
    return clock.now().getTime();
  };
  return { clock, sleeps, pacer, sendAt };
}

describe('createSlackPacer', () => {
  it('기본 간격은 1100ms', () => {
    expect(DEFAULT_SLACK_MIN_INTERVAL_MS).toBe(1100);
  });

  it('첫 호출은 기다리지 않는다', async () => {
    const h = harness();
    await h.sendAt();
    expect(h.sleeps).toEqual([]);
  });

  it('연속 호출은 서로 1100ms 이상 떨어진다', async () => {
    const h = harness();
    const times: number[] = [];
    for (let i = 0; i < 4; i++) times.push(await h.sendAt());
    for (let i = 1; i < times.length; i++) {
      expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(1100);
    }
    expect(h.sleeps).toEqual([1100, 1100, 1100]);
  });

  it('이미 간격이 지난 뒤의 호출은 기다리지 않고, 일부만 지났으면 남은 만큼만 기다린다', async () => {
    const h = harness();
    await h.sendAt();
    h.clock.advance(5000);
    await h.sendAt();
    expect(h.sleeps).toEqual([]);
    h.clock.advance(300);
    await h.sendAt();
    expect(h.sleeps).toEqual([800]);
  });

  it('동시에 기다리는 두 호출자(side 레인 두 슬롯)도 슬롯을 겹치지 않게 받는다', async () => {
    // sleep 이 완료되기 전에 두 번째 호출이 들어오도록, 시계를 직접 제어하는 지연 sleep 을 쓴다
    const clock = createFakeClock('2026-03-02T00:00:00.000Z');
    const pending: Array<{ ms: number; release: () => void }> = [];
    const pacer = createSlackPacer({
      clock,
      sleep: (ms) => new Promise<void>((resolve) => pending.push({ ms, release: resolve })),
    });
    const t0 = clock.now().getTime();
    const done: number[] = [];
    const run = async () => {
      await pacer.wait();
      done.push(clock.now().getTime());
    };
    const a = run(); // 슬롯 t0 (대기 없음)
    const b = run(); // 슬롯 t0+1100
    const c = run(); // 슬롯 t0+2200
    await a;
    expect(pending.map((p) => p.ms)).toEqual([1100, 2200]);
    // 각자의 슬롯 시각이 되면 풀린다
    clock.set(new Date(t0 + 1100));
    pending[0]!.release();
    await b;
    clock.set(new Date(t0 + 2200));
    pending[1]!.release();
    await c;
    expect(done).toEqual([t0, t0 + 1100, t0 + 2200]);
    for (let i = 1; i < done.length; i++) {
      expect(done[i]! - done[i - 1]!).toBeGreaterThanOrEqual(1100);
    }
  });

  it('minIntervalMs 를 지정하면 그 간격을 쓴다', async () => {
    const h = harness(250);
    await h.sendAt();
    await h.sendAt();
    expect(h.sleeps).toEqual([250]);
  });

  it('이미 중단된 신호로 호출하면 슬롯을 소비하지 않고 SlackPacerAbortedError', async () => {
    const h = harness();
    const ac = new AbortController();
    ac.abort();
    await expect(h.pacer.wait(ac.signal)).rejects.toBeInstanceOf(SlackPacerAbortedError);
    // 슬롯이 소비되지 않았으므로 다음 호출은 기다리지 않는다
    await h.sendAt();
    expect(h.sleeps).toEqual([]);
  });

  it('기다리는 동안 중단되면 SlackPacerAbortedError', async () => {
    const clock = createFakeClock();
    const ac = new AbortController();
    const pacer = createSlackPacer({
      clock,
      sleep: async () => {
        ac.abort(); // sleep 이 중단 신호로 조기 반환하는 상황
      },
    });
    await pacer.wait(); // 첫 슬롯
    await expect(pacer.wait(ac.signal)).rejects.toBeInstanceOf(SlackPacerAbortedError);
  });
});

describe('noopSlackPacer', () => {
  it('기다리지 않고, 중단된 신호면 SlackPacerAbortedError', async () => {
    await noopSlackPacer.wait();
    const ac = new AbortController();
    ac.abort();
    await expect(noopSlackPacer.wait(ac.signal)).rejects.toBeInstanceOf(SlackPacerAbortedError);
  });
});
