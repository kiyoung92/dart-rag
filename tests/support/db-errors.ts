// DB 오류 흉내 (오류 가리기 단위 테스트용, P2-M5 PD-54). 실제 drizzle·pg 오류와 같은 모양을 만든다.
import { DrizzleQueryError } from 'drizzle-orm/errors';

/** pg 의 DatabaseError 와 같은 생성자 이름·필드를 가진 오류 (message 에 값이 들어간다) */
export class DatabaseError extends Error {
  code?: string;
  constraint?: string;
  table?: string;
  detail?: string;
  where?: string;
  constructor(
    message: string,
    fields: {
      code?: string;
      constraint?: string;
      table?: string;
      detail?: string;
      where?: string;
    } = {},
  ) {
    super(message);
    this.name = 'error'; // 실제 pg 오류의 name 은 'error' 이므로 생성자 이름으로 판정해야 한다
    Object.assign(this, fields);
  }
}

export const SECRET_TEXT = '비밀 질문 텍스트';

/** 질문 텍스트가 매개변수로 묶인 INSERT 가 23505 로 실패한 DrizzleQueryError */
export function drizzleUniqueViolation(): DrizzleQueryError {
  const cause = new DatabaseError(
    `duplicate key value violates unique constraint "qa_question_pending_uq"`,
    {
      code: '23505',
      constraint: 'qa_question_pending_uq',
      table: 'qa_question',
      detail: `Key (report_id)=(${SECRET_TEXT}) already exists.`,
      where: `SQL statement "INSERT INTO qa_question ... ${SECRET_TEXT}"`,
    },
  );
  return new DrizzleQueryError(
    'INSERT INTO "qa_question" ("question") VALUES ($1)',
    [SECRET_TEXT],
    cause,
  );
}
