// P3-M3 (수정 1차): 전체 재무제표 관리자 오류 라벨 — 새 분류 all_rows_rejected·unstorable_response 와 기존 분류·폴백
import { describe, expect, it } from 'vitest';
import { finFullErrorLabel } from '@/lib/fin-full';

describe('finFullErrorLabel', () => {
  it('all_rows_rejected: 응답 행을 모두 해석하지 못함 (형식 변경 가능성)', () => {
    expect(finFullErrorLabel('all_rows_rejected', null)).toBe(
      '응답 행을 모두 해석하지 못함 (형식 변경 가능성)',
    );
  });

  it('unstorable_response: 응답을 저장할 수 없음 (허용되지 않는 문자)', () => {
    expect(finFullErrorLabel('unstorable_response', null)).toBe(
      '응답을 저장할 수 없음 (허용되지 않는 문자)',
    );
  });

  it('기존 분류 라벨은 그대로이고 status 가 있으면 상태 코드가 붙는다', () => {
    expect(finFullErrorLabel('too_many_rows', null)).toBe('행 수가 너무 많음');
    expect(finFullErrorLabel('invalid_response', '000')).toBe('응답 형식 오류, 상태 코드 000');
    expect(finFullErrorLabel('dart_020', null)).toBe('OpenDART 오류 (상태 코드 020)');
  });

  it('errorClass 가 없으면 null, 모르는 분류는 기타 오류로 표시한다', () => {
    expect(finFullErrorLabel(null, null)).toBeNull();
    expect(finFullErrorLabel('', null)).toBeNull();
    expect(finFullErrorLabel('weird_class', null)).toBe('기타 오류 (weird_class)');
  });
});
