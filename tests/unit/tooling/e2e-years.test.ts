// P3-M4 H1: E2E 의 사업연도는 소스에 박지 않고 시계에서 계산한다.
// - 도우미(tests/e2e/support/years.ts)를 주입한 시각으로 점검하고 (KST 경계 포함)
// - /compare 스펙·시드에 2021–2025 리터럴이 남아 있지 않은지 정적으로 확인한다
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { compareYears, e2eNow, latestFullYear, yearWindow } from '../../e2e/support/years';

const ROOT = path.resolve(import.meta.dirname, '../../..');

describe('latestFullYear: 서버와 같은 KST 연도 - 1', () => {
  it.each([
    ['2026-12-16T00:00:00Z', 2025],
    ['2026-12-31T14:59:59Z', 2025], // KST 2026-12-31 23:59:59
    ['2026-12-31T15:00:00Z', 2026], // KST 2027-01-01 00:00:00 — 연도 경계
    ['2027-01-01T00:00:00Z', 2026],
    ['2027-06-01T00:00:00Z', 2026],
    ['2028-01-01T00:00:00+09:00', 2027],
    ['2027-12-31T14:59:59Z', 2026],
  ])('%s → %s', (iso, expected) => {
    expect(latestFullYear(new Date(iso))).toBe(expected);
  });
});

describe('compareYears / yearWindow: 최신 5개 사업연도 (오래된 순)', () => {
  it('2026-12-16 → 2021..2025 (현재 시드와 같은 값)', () => {
    expect(compareYears(new Date('2026-12-16T00:00:00Z'))).toEqual([2021, 2022, 2023, 2024, 2025]);
  });

  it('2027-01-01 KST 이후에는 한 해 밀린다 (2022..2026)', () => {
    expect(compareYears(new Date('2026-12-31T15:00:00Z'))).toEqual([2022, 2023, 2024, 2025, 2026]);
  });

  it('yearWindow 는 개수와 순서를 지킨다', () => {
    expect(yearWindow(2030)).toEqual([2026, 2027, 2028, 2029, 2030]);
    expect(yearWindow(2030, 2)).toEqual([2029, 2030]);
    expect(yearWindow(2030, 1)).toEqual([2030]);
  });
});

describe('e2eNow: 기본은 실제 시각, E2E_FAKE_NOW 로만 옮긴다', () => {
  const saved = process.env.E2E_FAKE_NOW;
  afterEach(() => {
    if (saved === undefined) delete process.env.E2E_FAKE_NOW;
    else process.env.E2E_FAKE_NOW = saved;
  });

  it('설정이 없으면 지금', () => {
    delete process.env.E2E_FAKE_NOW;
    expect(Math.abs(e2eNow().getTime() - Date.now())).toBeLessThan(5_000);
  });

  it('유효한 ISO 시각이면 그 시각', () => {
    process.env.E2E_FAKE_NOW = '2027-01-05T00:00:00Z';
    expect(e2eNow().toISOString()).toBe('2027-01-05T00:00:00.000Z');
    expect(compareYears()).toEqual([2022, 2023, 2024, 2025, 2026]);
  });

  it('잘못된 값은 무시하고 지금을 쓴다', () => {
    process.env.E2E_FAKE_NOW = 'not-a-date';
    expect(Math.abs(e2eNow().getTime() - Date.now())).toBeLessThan(5_000);
  });
});

describe('/compare E2E 소스에 사업연도 리터럴(2021–2025)이 없다', () => {
  const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');
  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

  it.each(['tests/e2e/compare.spec.ts', 'tests/e2e/support/compare-data.ts'])('%s', (file) => {
    const code = strip(read(file));
    // 접수번호·금액 같은 긴 숫자는 제외하고 독립된 연도 토큰만 본다
    const hits = [...code.matchAll(/(?<![\d.])(202[0-9])(?![\d])/g)].map((m) => m[1]);
    expect(hits).toEqual([]);
  });

  it('연도 계산은 years.ts 한 곳에 있다 (KST 연도 - 1 을 다른 시드에서 되풀이하지 않는다)', () => {
    for (const f of [
      'tests/e2e/support/compare-data.ts',
      'tests/e2e/support/full-statement-data.ts',
    ]) {
      expect(strip(read(f)), f).not.toContain('getUTCFullYear');
    }
    expect(read('tests/e2e/support/years.ts')).toContain('getUTCFullYear');
  });
});
