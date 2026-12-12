// P2-M3 수정 2: errorName — 예상 밖 오류의 생성자 이름만 로그에 남기고 문구·매개변수는 보지 않는다
import { describe, expect, it } from 'vitest';
import { errorName } from '@/core/summaries/generate';

class DrizzleLikeError extends Error {}

describe('errorName', () => {
  it('내장 오류는 생성자 이름을 돌려준다', () => {
    expect(errorName(new TypeError('x'))).toBe('TypeError');
    expect(errorName(new Error('x'))).toBe('Error');
  });

  it('하위 클래스는 그 클래스 이름을 돌려준다 (err.name 이 아님)', () => {
    expect(errorName(new DrizzleLikeError('x'))).toBe('DrizzleLikeError');
    const e = new Error('x');
    e.name = 'attacker controlled name';
    expect(errorName(e)).toBe('Error');
  });

  it('문구(message)는 결과에 들어가지 않는다', () => {
    const secret = 'SENTINEL-insert into x values (1)';
    expect(errorName(new RangeError(secret))).toBe('RangeError');
    expect(errorName(new RangeError(secret))).not.toContain('SENTINEL');
  });

  it('객체가 아니면 null 이다 (문자열·null·undefined·숫자)', () => {
    expect(errorName('str')).toBeNull();
    expect(errorName(null)).toBeNull();
    expect(errorName(undefined)).toBeNull();
    expect(errorName(42)).toBeNull();
  });

  it('생성자 이름이 식별자 형태가 아니면 null 이다', () => {
    expect(errorName({ constructor: { name: 'a b' } })).toBeNull();
    expect(errorName({ constructor: { name: '' } })).toBeNull();
    expect(errorName({ constructor: { name: '1abc' } })).toBeNull();
    expect(errorName({ constructor: { name: 'x; DROP TABLE' } })).toBeNull();
    expect(errorName({ constructor: { name: 123 } })).toBeNull();
    expect(errorName({ constructor: {} })).toBeNull();
  });

  it('64자 이하 식별자는 통과, 65자는 null 이다', () => {
    expect(errorName({ constructor: { name: 'A'.repeat(64) } })).toBe('A'.repeat(64));
    expect(errorName({ constructor: { name: 'A'.repeat(65) } })).toBeNull();
  });

  it('프로토타입 없는 객체는 null 이다', () => {
    expect(errorName(Object.create(null))).toBeNull();
  });
});
