// P2-M5 (PD-54, M5-9): jobs.last_error 로 저장되는 오류 문자열 — DB 오류는 쿼리·매개변수·pg 메시지 없이 이름·SQLSTATE·제약만
import { describe, expect, it } from 'vitest';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { describeError } from '@/core/jobs/queue';
import { clearRegisteredSecrets, registerSecret } from '@/core/shared/logger';
import { DatabaseError, SECRET_TEXT, drizzleUniqueViolation } from '../../support/db-errors';

describe('describeError', () => {
  it('DrizzleQueryError(23505): "이름[SQLSTATE]: 고정 문구 (제약)" 만 남고 매개변수·쿼리·pg 메시지가 없다', () => {
    const text = describeError(drizzleUniqueViolation());
    expect(text).toBe(
      'DrizzleQueryError[23505]: 쿼리 실패(쿼리·매개변수 생략) (qa_question_pending_uq)',
    );
    expect(text).not.toContain('비밀');
    expect(text).not.toContain('INSERT');
    expect(text).not.toContain('params');
    expect(text).not.toContain('Key (');
  });

  it('SQLSTATE 를 알 수 없으면 [-] 이고 제약이 없으면 괄호도 없다', () => {
    expect(describeError(new DrizzleQueryError('SELECT $1', [SECRET_TEXT]))).toBe(
      'DrizzleQueryError[-]: 쿼리 실패(쿼리·매개변수 생략)',
    );
  });

  // P2-M5 리뷰 F2: SQLSTATE 가 없는 연결 수준 오류는 cause 의 Node 오류 코드·이름으로 장애와 버그를 구분한다
  it('SQLSTATE 없이 cause.code 가 ECONNREFUSED 면 "[-/ECONNREFUSED]" 와 (원인 이름) 이 붙고 cause 메시지는 없다', () => {
    const cause = Object.assign(new Error(`connect ECONNREFUSED 10.0.0.5:5432 ${SECRET_TEXT}`), {
      code: 'ECONNREFUSED',
    });
    const text = describeError(new DrizzleQueryError('SELECT $1', [SECRET_TEXT], cause));
    expect(text).toBe(
      'DrizzleQueryError[-/ECONNREFUSED]: 쿼리 실패(쿼리·매개변수 생략) (원인 Error)',
    );
    expect(text).not.toContain('10.0.0.5');
    expect(text).not.toContain('connect ');
    expect(text).not.toContain('비밀');
  });

  it('cause 에 code 가 없으면 [-] 에 (원인 이름) 만 붙는다 (풀 시간 초과 등)', () => {
    const cause = new Error(`timeout exceeded when trying to connect ${SECRET_TEXT}`);
    const text = describeError(new DrizzleQueryError('SELECT $1', [SECRET_TEXT], cause));
    expect(text).toBe('DrizzleQueryError[-]: 쿼리 실패(쿼리·매개변수 생략) (원인 Error)');
    expect(text).not.toContain('timeout');
    expect(text).not.toContain('비밀');
  });

  it('cause 의 생성자 이름이 있으면 그 이름이 (원인 …) 에 쓰인다', () => {
    class ConnectionTimeoutError extends Error {}
    const text = describeError(
      new DrizzleQueryError('SELECT 1', [], new ConnectionTimeoutError('메시지 비밀')),
    );
    expect(text).toBe(
      'DrizzleQueryError[-]: 쿼리 실패(쿼리·매개변수 생략) (원인 ConnectionTimeoutError)',
    );
    expect(text).not.toContain('비밀');
  });

  it('SQLSTATE 가 있으면 cause 이름·코드는 붙지 않는다 (예전 출력과 바이트 단위로 같다)', () => {
    // drizzleUniqueViolation 은 cause(DatabaseError, 23505) 를 가진다 — 위 첫 테스트와 같은 문자열이어야 한다
    expect(describeError(drizzleUniqueViolation())).toBe(
      'DrizzleQueryError[23505]: 쿼리 실패(쿼리·매개변수 생략) (qa_question_pending_uq)',
    );
    const withStateAndNodeCode = new DrizzleQueryError(
      'SELECT 1',
      [],
      Object.assign(new DatabaseError('m', { code: '40001' }), { cause: { code: 'ECONNRESET' } }),
    );
    expect(describeError(withStateAndNodeCode)).toBe(
      'DrizzleQueryError[40001]: 쿼리 실패(쿼리·매개변수 생략)',
    );
  });

  it('E 로 시작하지 않거나 모양이 나쁜 cause.code 는 버린다 (사용자 데이터가 코드로 새지 않는다)', () => {
    for (const code of [
      '비밀 질문 텍스트',
      'econnrefused',
      'XYZ',
      'E',
      'E1',
      `E${'A'.repeat(40)}`,
      'ERR X',
    ]) {
      const text = describeError(
        new DrizzleQueryError('SELECT 1', [], Object.assign(new Error('m'), { code })),
      );
      expect(text, `code=${code}`).toBe(
        'DrizzleQueryError[-]: 쿼리 실패(쿼리·매개변수 생략) (원인 Error)',
      );
    }
  });

  it('pg DatabaseError(22P02)는 입력값이 든 메시지를 버린다', () => {
    const err = new DatabaseError(`invalid input syntax for type integer: "${SECRET_TEXT}"`, {
      code: '22P02',
    });
    expect(describeError(err)).toBe('DatabaseError[22P02]: 쿼리 실패(쿼리·매개변수 생략)');
  });

  it('회귀: DB 오류가 아닌 Error 는 예전 형식 "이름[코드]: 메시지" 다', () => {
    expect(describeError(new Error('연결 실패'))).toBe('Error: 연결 실패');
    expect(describeError(Object.assign(new TypeError('나쁨'), { code: 'ERR_X' }))).toBe(
      'TypeError[ERR_X]: 나쁨',
    );
    expect(describeError('문자열 오류')).toBe('문자열 오류');
    expect(describeError(42)).toBe('알 수 없는 오류');
  });

  it('회귀: 비밀값 마스킹은 일반 오류에 그대로 적용된다', () => {
    clearRegisteredSecrets();
    registerSecret('exampleSecretToken9999');
    try {
      expect(describeError(new Error('키 exampleSecretToken9999 거부'))).not.toContain(
        'exampleSecretToken9999',
      );
    } finally {
      clearRegisteredSecrets();
    }
  });

  it('회귀: 길이는 2000자로 자른다 (일반 오류)', () => {
    expect(describeError(new Error('가'.repeat(5000))).length).toBe(2000);
  });
});
