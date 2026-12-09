// OpenDART status 코드 매핑 (계획 §5 표; AC13–AC16 핵심)
import { describe, expect, it } from 'vitest';
import {
  classifyDartStatus,
  dartStatusLabel,
  isHaltStatus,
  isRetryableStatus,
} from '@/core/opendart/status-codes';

describe('classifyDartStatus', () => {
  it.each([
    ['000', 'ok'],
    ['013', 'no_data'],
    ['014', 'not_found'],
    ['020', 'rate_limited'],
    ['800', 'maintenance'],
    ['010', 'config_error'],
    ['011', 'config_error'],
    ['012', 'config_error'],
    ['901', 'config_error'],
    ['021', 'request_error'],
    ['100', 'request_error'],
    ['101', 'request_error'],
    ['900', 'retryable'],
  ] as const)('%s → %s', (code, kind) => {
    expect(classifyDartStatus(code)).toBe(kind);
  });

  it('알 수 없는 코드는 재시도 불가 요청 오류', () => {
    expect(classifyDartStatus('999')).toBe('request_error');
    expect(classifyDartStatus('')).toBe('request_error');
    expect(dartStatusLabel('999')).toBe('알 수 없는 오류');
  });

  it('halt 를 일으키는 코드는 020/800/010/011/012/901 뿐', () => {
    const haltCodes = ['020', '800', '010', '011', '012', '901'];
    for (const c of haltCodes) expect(isHaltStatus(c)).toBe(true);
    for (const c of ['000', '013', '014', '021', '100', '101', '900']) {
      expect(isHaltStatus(c)).toBe(false);
    }
  });

  it('재시도 가능한 코드는 900 뿐', () => {
    expect(isRetryableStatus('900')).toBe(true);
    for (const c of ['000', '013', '014', '020', '021', '100', '101', '800', '010', '901']) {
      expect(isRetryableStatus(c)).toBe(false);
    }
  });

  it('모든 코드에 한국어 설명이 있다', () => {
    for (const c of [
      '000',
      '010',
      '011',
      '012',
      '013',
      '014',
      '020',
      '021',
      '100',
      '101',
      '800',
      '900',
      '901',
    ]) {
      expect(dartStatusLabel(c)).toMatch(/[가-힣]/);
    }
  });
});
