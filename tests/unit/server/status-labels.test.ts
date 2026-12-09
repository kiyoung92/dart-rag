// 수집 오류 코드 라벨(M6-6)과 파이프라인 상태 라벨 완비(M6-5)
import { describe, expect, it } from 'vitest';
import {
  DOCUMENT_PIPELINE_STATUS_LABELS,
  DOCUMENT_STATUS_KEYS,
  POLL_ERROR_LABELS,
  SUMMARY_PIPELINE_STATUS_LABELS,
  SUMMARY_STATUS_KEYS,
  pollErrorLabel,
} from '@/server/contracts';
import { FILING_DOCUMENT_STATUSES } from '@/db/schema/documents';
import { SUMMARY_STATUSES } from '@/db/schema/summaries';

describe('pollErrorLabel', () => {
  it('null/빈 문자열은 null', () => {
    expect(pollErrorLabel(null)).toBeNull();
    expect(pollErrorLabel('')).toBeNull();
  });

  it('dart_NNN 은 상태 코드를 넣은 문구', () => {
    expect(pollErrorLabel('dart_020')).toBe('OpenDART 오류 (상태 코드 020)');
    expect(pollErrorLabel('dart_010')).toBe('OpenDART 오류 (상태 코드 010)');
    expect(pollErrorLabel('dart_800')).toBe('OpenDART 오류 (상태 코드 800)');
  });

  it('어휘 전체에 한국어 문구가 있다', () => {
    const expected: Record<string, string> = {
      http_5xx: 'OpenDART 서버 오류(5xx)',
      http_4xx: 'OpenDART 요청 오류(4xx)',
      timeout: '응답 시간 초과',
      network: '네트워크 오류',
      invalid_response: '응답 형식 오류',
      response_too_large: '응답이 너무 큼',
      halted: 'OpenDART 호출 중단 중',
      soft_cap: '일일 소프트 상한',
      aborted: '작업 중단',
      internal_error: '내부 오류',
    };
    for (const [code, label] of Object.entries(expected)) {
      expect(pollErrorLabel(code), code).toBe(label);
    }
    // 어휘 표와 기대표가 같은 집합 (코드 추가 시 테스트가 알려 준다)
    expect(Object.keys(POLL_ERROR_LABELS).sort()).toEqual(Object.keys(expected).sort());
  });

  it('모르는 코드는 원문을 괄호로 붙인 폴백', () => {
    expect(pollErrorLabel('weird_code')).toBe('기타 오류 (weird_code)');
    expect(pollErrorLabel('dart_12')).toBe('기타 오류 (dart_12)');
    expect(pollErrorLabel('dart_0200')).toBe('기타 오류 (dart_0200)');
  });

  it('Object 프로토타입 키(constructor 등)를 라벨로 오인하지 않는다', () => {
    expect(pollErrorLabel('constructor')).toBe('기타 오류 (constructor)');
    expect(pollErrorLabel('toString')).toBe('기타 오류 (toString)');
    expect(pollErrorLabel('__proto__')).toBe('기타 오류 (__proto__)');
  });
});

describe('파이프라인 상태 라벨 (M6-5)', () => {
  it('문서 상태 키는 스키마의 모든 상태와 같고 라벨이 모두 있다', () => {
    expect([...DOCUMENT_STATUS_KEYS].sort()).toEqual([...FILING_DOCUMENT_STATUSES].sort());
    for (const k of DOCUMENT_STATUS_KEYS) {
      expect(DOCUMENT_PIPELINE_STATUS_LABELS[k], k).toMatch(/\S/);
    }
  });

  it('요약 상태 키는 스키마의 모든 상태와 같고 라벨이 모두 다르다 (개수 표에서 구분됨)', () => {
    expect([...SUMMARY_STATUS_KEYS].sort()).toEqual([...SUMMARY_STATUSES].sort());
    const labels = SUMMARY_STATUS_KEYS.map((k) => SUMMARY_PIPELINE_STATUS_LABELS[k]);
    for (const l of labels) expect(l).toMatch(/\S/);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('문서 라벨도 서로 다르다', () => {
    const labels = DOCUMENT_STATUS_KEYS.map((k) => DOCUMENT_PIPELINE_STATUS_LABELS[k]);
    expect(new Set(labels).size).toBe(labels.length);
  });
});
