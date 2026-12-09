// B4: 시장 구분 갱신 오류 코드 고정 집합, 한국어 라벨, system_state 값 파싱(이전 형식 호환)
import { describe, expect, it } from 'vitest';
import {
  MARKET_SYNC_ERROR_CODES,
  MARKET_SYNC_ERROR_LABELS,
  isMarketSyncErrorCode,
} from '@/lib/market-sync-errors';
import { parseMarketSyncValue } from '@/db/schema/ops';

const base = {
  status: 'partial',
  startedAt: '2026-03-03T00:00:00.000Z',
  finishedAt: '2026-03-03T00:05:00.000Z',
  updatedCount: 3,
  remainingUnknown: 2,
  error: null,
  lastSuccessAt: null,
};

describe('MARKET_SYNC_ERROR_CODES', () => {
  it('고정된 코드 집합이다', () => {
    expect([...MARKET_SYNC_ERROR_CODES]).toEqual([
      'soft_cap',
      'rate_limited',
      'config_error',
      'maintenance',
      'aborted',
      'yielded_to_poll',
      'call_limit_reached',
      'phase_a_failed',
      'phase_b_failed',
      'internal_error',
    ]);
  });

  it('모든 코드에 한국어 라벨이 있고 코드 문자열 자체가 라벨이 아니다', () => {
    for (const code of MARKET_SYNC_ERROR_CODES) {
      const label = MARKET_SYNC_ERROR_LABELS[code];
      expect(label, code).toMatch(/[가-힣]/);
      expect(label).not.toBe(code);
      expect(label).not.toContain('_');
    }
    expect(Object.keys(MARKET_SYNC_ERROR_LABELS).sort()).toEqual(
      [...MARKET_SYNC_ERROR_CODES].sort(),
    );
  });

  it('isMarketSyncErrorCode', () => {
    expect(isMarketSyncErrorCode('soft_cap')).toBe(true);
    expect(isMarketSyncErrorCode('phase_b_http_5xx')).toBe(false);
    expect(isMarketSyncErrorCode(null)).toBe(false);
    expect(isMarketSyncErrorCode(7)).toBe(false);
  });
});

describe('parseMarketSyncValue (B4)', () => {
  it('고정 코드는 그대로 읽는다', () => {
    for (const code of MARKET_SYNC_ERROR_CODES) {
      expect(parseMarketSyncValue({ ...base, error: code })!.error).toBe(code);
    }
  });

  it('이전 형식/알 수 없는 오류 코드는 internal_error 로 취급한다', () => {
    for (const legacy of ['phase_b_http_5xx', 'phase_a_network', 'yielded', '', 'x']) {
      expect(parseMarketSyncValue({ ...base, error: legacy })!.error, legacy).toBe(
        'internal_error',
      );
    }
  });

  it('error 가 없거나 null 이면 null', () => {
    expect(parseMarketSyncValue({ ...base, error: null })!.error).toBeNull();
    const { error: _e, ...noError } = base;
    expect(parseMarketSyncValue(noError)!.error).toBeNull();
  });

  it('phaseACompletedAt / phaseBCursor 를 읽고 잘못된 값은 null', () => {
    const ok = parseMarketSyncValue({
      ...base,
      phaseACompletedAt: '2026-03-03T00:01:00.000Z',
      phaseBCursor: '00126380',
    })!;
    expect(ok.phaseACompletedAt).toBe('2026-03-03T00:01:00.000Z');
    expect(ok.phaseBCursor).toBe('00126380');
    const bad = parseMarketSyncValue({ ...base, phaseACompletedAt: 'nope', phaseBCursor: '123' })!;
    expect(bad.phaseACompletedAt).toBeNull();
    expect(bad.phaseBCursor).toBeNull();
    const missing = parseMarketSyncValue(base)!;
    expect(missing.phaseACompletedAt).toBeNull();
    expect(missing.phaseBCursor).toBeNull();
  });

  it('형식이 틀리면 null', () => {
    expect(parseMarketSyncValue(null)).toBeNull();
    expect(parseMarketSyncValue({ ...base, status: 'bogus' })).toBeNull();
    expect(parseMarketSyncValue({ ...base, startedAt: 'x' })).toBeNull();
  });
});
