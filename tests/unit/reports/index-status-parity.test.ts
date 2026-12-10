// P2-M1: 색인 상태 값의 단일 출처 정합성 — 스키마(REPORT_INDEX_STATUSES)와 /status 계약(REPORT_INDEX_STATUS_KEYS)이 같아야 한다
// (계약 파일은 db 모듈을 import 하지 않아 값을 손으로 복제한다. 한쪽만 바뀌면 /status 가 조용히 과소 집계한다)
import { describe, expect, it } from 'vitest';
import { REPORT_INDEX_STATUSES } from '@/db/schema/reports';
import { REPORT_INDEX_STATUS_KEYS, REPORT_INDEX_STATUS_LABELS } from '@/server/contracts';

describe('REPORT_INDEX_STATUSES ↔ REPORT_INDEX_STATUS_KEYS', () => {
  it('두 목록은 순서와 관계없이 같은 집합이다', () => {
    expect(new Set<string>(REPORT_INDEX_STATUS_KEYS)).toEqual(
      new Set<string>(REPORT_INDEX_STATUSES),
    );
  });

  it('각 목록에 중복이 없다', () => {
    expect(new Set(REPORT_INDEX_STATUS_KEYS).size).toBe(REPORT_INDEX_STATUS_KEYS.length);
    expect(new Set(REPORT_INDEX_STATUSES).size).toBe(REPORT_INDEX_STATUSES.length);
  });

  it('모든 상태에 표시 라벨이 있다', () => {
    for (const k of REPORT_INDEX_STATUSES) {
      expect(REPORT_INDEX_STATUS_LABELS[k as keyof typeof REPORT_INDEX_STATUS_LABELS]).toBeTruthy();
    }
    expect(Object.keys(REPORT_INDEX_STATUS_LABELS).sort()).toEqual(
      [...REPORT_INDEX_STATUSES].sort(),
    );
  });
});
