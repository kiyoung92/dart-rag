// 공통 애플리케이션 오류 타입.
// message 는 사용자에게 노출될 수 있는 한국어 문구이며, 비밀값·내부 정보를 담지 않는다.

export interface AppErrorOptions {
  /** HTTP 응답으로 변환될 때의 상태 코드 (기본 500) */
  status?: number;
  cause?: unknown;
  /** 로그용 부가 정보 (로거에서 마스킹됨) */
  details?: Record<string, unknown>;
}

export class AppError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(code: string, message: string, options: AppErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = new.target.name;
    this.code = code;
    this.status = options.status ?? 500;
    this.details = options.details;
  }
}

/** 입력값 검증 실패 (400) */
export class ValidationError extends AppError {
  constructor(message = '입력값이 올바르지 않습니다.', options: AppErrorOptions = {}) {
    super('invalid_input', message, { status: 400, ...options });
  }
}

/** 대상 없음 (404) */
export class NotFoundError extends AppError {
  constructor(
    code = 'not_found',
    message = '대상을 찾을 수 없습니다.',
    options: AppErrorOptions = {},
  ) {
    super(code, message, { status: 404, ...options });
  }
}

/** 상태 충돌 (409) */
export class ConflictError extends AppError {
  constructor(code: string, message: string, options: AppErrorOptions = {}) {
    super(code, message, { status: 409, ...options });
  }
}

/** 환경 설정 오류 — 기동 시 즉시 실패시키기 위한 용도 */
export class ConfigError extends AppError {
  constructor(message: string, options: AppErrorOptions = {}) {
    super('config_error', message, { status: 500, ...options });
  }
}

export function isAppError(err: unknown): err is AppError {
  return err instanceof AppError;
}

/** 알 수 없는 throw 값을 Error 로 정규화 */
export function toError(err: unknown): Error {
  if (err instanceof Error) return err;
  return new Error(typeof err === 'string' ? err : '알 수 없는 오류');
}
