// P2-M5 (PD-54, M5-9): toErrorResponse — 쿼리 실패(질문 텍스트가 매개변수)가 500 응답·로그 어디에도 새지 않는다
import { describe, expect, it } from 'vitest';
import { toErrorResponse } from '@/server/http';
import { AppError } from '@/core/shared/errors';
import { createCapturedLogger } from '../../support/capture-logger';
import { DatabaseError, SECRET_TEXT, drizzleUniqueViolation } from '../../support/db-errors';

describe('toErrorResponse 의 DB 오류 가리기', () => {
  it('DrizzleQueryError → 500 internal_error 이고 http.unhandled_error 로그에 매개변수·쿼리·질문 텍스트가 없다', async () => {
    const cap = createCapturedLogger();
    const res = toErrorResponse(drizzleUniqueViolation(), cap.logger);
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('internal_error');
    expect(JSON.stringify(body)).not.toContain('비밀');

    expect(cap.records).toHaveLength(1);
    expect(cap.records[0]).toMatchObject({ level: 'error', msg: 'http.unhandled_error' });
    const text = cap.text();
    expect(text).not.toContain('비밀');
    expect(text).not.toContain(SECRET_TEXT);
    expect(text).not.toContain('INSERT');
    expect(text).not.toContain('params');
    expect(text).not.toContain('Failed query');
    // 진단 정보(이름·SQLSTATE·제약)는 남는다
    expect(text).toContain('DrizzleQueryError');
    expect(text).toContain('23505');
    expect(text).toContain('qa_question_pending_uq');
  });

  it('pg DatabaseError(22P02)도 같다', async () => {
    const cap = createCapturedLogger();
    const err = new DatabaseError(`invalid input syntax for type integer: "${SECRET_TEXT}"`, {
      code: '22P02',
    });
    const res = toErrorResponse(err, cap.logger);
    expect(res.status).toBe(500);
    expect(cap.text()).not.toContain('비밀');
    expect(cap.text()).toContain('22P02');
  });

  it('http.app_error: 5xx AppError 의 cause 가 DB 오류여도 로그에 값이 없다', async () => {
    const cap = createCapturedLogger();
    const appErr = new AppError('internal_error', '저장 실패', {
      status: 500,
      cause: drizzleUniqueViolation(),
    });
    const res = toErrorResponse(appErr, cap.logger);
    expect(res.status).toBe(500);
    expect(cap.records[0]).toMatchObject({ msg: 'http.app_error' });
    expect(cap.text()).not.toContain('비밀');
    expect(cap.text()).not.toContain('INSERT');
  });

  it('회귀: 일반 Error 는 예전처럼 메시지가 로그에 남는다', () => {
    const cap = createCapturedLogger();
    const res = toErrorResponse(new Error('알 수 없는 실패'), cap.logger);
    expect(res.status).toBe(500);
    expect(cap.text()).toContain('알 수 없는 실패');
  });
});
