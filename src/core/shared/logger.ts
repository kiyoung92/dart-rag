// JSON 라인 로거 + 비밀값 마스킹 (AC30).
// 모든 로그 레코드는 출력 직전에 maskValue() 를 거치므로, 호출부에서 실수로
// API 키·웹훅 URL·비밀번호 해시 등을 넘겨도 원문이 기록되지 않는다.

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export const MASK = '***';

// ---------------------------------------------------------------------------
// 비밀값 마스킹
// ---------------------------------------------------------------------------

/** 등록된 비밀값 원문 (환경 변수에서 읽은 키 등). 값 자체를 문자열 치환으로 가린다. */
const registeredSecrets = new Set<string>();

/**
 * 비밀값을 마스킹 대상으로 등록한다. 너무 짧은 값(4자 미만)은 오탐 방지를 위해 무시한다.
 * 프로세스 기동 시 env 파싱 직후 호출한다.
 */
export function registerSecret(value: string | undefined | null): void {
  if (!value || value.length < 4) return;
  registeredSecrets.add(value);
  // URL 인코딩된 형태로 로그에 나타날 수도 있으므로 함께 등록
  const encoded = encodeURIComponent(value);
  if (encoded !== value) registeredSecrets.add(encoded);
}

/** 테스트 전용: 등록된 비밀값 초기화 */
export function clearRegisteredSecrets(): void {
  registeredSecrets.clear();
}

/** 키 이름만으로 값 전체를 가리는 필드명 패턴 (부분 일치) */
const SENSITIVE_KEY_RE =
  /(api[_-]?key|apikey|crtfc[_-]?key|encryption[_-]?key|secret|password|passwd|authorization|cookie|webhook|credential|private[_-]?key)/i;

/**
 * 토큰류 필드명 패턴. 'token' 을 부분 일치로 잡으면 input_tokens/maxOutputTokens 같은
 * 사용량 지표까지 가려지므로, 키를 snake_case 로 정규화한 뒤 마지막 단어가 token 인 경우만 가린다.
 * 예) token, access_token, accessToken, sessionToken, slackBotToken, x-auth-token, csrftoken
 * 제외) input_tokens, output_tokens, maxOutputTokens, tokenCount
 */
const TOKEN_KEY_RE = /(^|_)(access|refresh|session|id|auth|bearer|api|csrf|xsrf)?token$/;

/**
 * 복수형/접두가 붙은 토큰 값 필드 (예: sessionTokens, raw_session_tokens, accessTokens, csrf_tokens).
 * 복수형은 사용량 지표(input_tokens 등)와 겹치므로 자격 증명 접두가 있을 때만 가린다.
 */
const PLURAL_TOKEN_KEY_RE = /(^|_)(access|refresh|session|id|auth|bearer|api|csrf|xsrf)_?tokens$/;

/** 세션 쿠키 등 원문 토큰을 담는 필드 (예: session_cookie_value, rawToken, tokenValue) */
const RAW_TOKEN_KEY_RE = /(^|_)(raw_token|token_value|session_id|sid)$/;

/** 필드명이 민감한 값을 담는지 판단 */
export function isSensitiveKey(key: string): boolean {
  if (SENSITIVE_KEY_RE.test(key)) return true;
  const normalized = key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/-/g, '_')
    .toLowerCase();
  return (
    TOKEN_KEY_RE.test(normalized) ||
    PLURAL_TOKEN_KEY_RE.test(normalized) ||
    RAW_TOKEN_KEY_RE.test(normalized)
  );
}

/** 문자열 내부에서 비밀값 형태를 찾아 가리는 패턴 */
const SECRET_PATTERNS: Array<[RegExp, string]> = [
  // OpenDART 인증키 쿼리 파라미터
  [/(crtfc_key=)[^&\s"'<>]+/gi, `$1${MASK}`],
  // Slack Incoming Webhook URL
  [/https:\/\/hooks\.slack\.com\/[^\s"'<>]+/gi, `https://hooks.slack.com/${MASK}`],
  // Anthropic / OpenAI 형태의 키
  [/\bsk-ant-[A-Za-z0-9_-]{8,}/g, MASK],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, MASK],
  // Authorization 헤더 값
  [/(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, `$1${MASK}`],
  // 접속 문자열의 비밀번호 (scheme://user:password@host)
  [/([a-z][a-z0-9+.-]*:\/\/[^:/\s@]+:)[^@\s]+@/gi, `$1${MASK}@`],
  // 관리자 세션 쿠키 값 (Cookie/Set-Cookie 헤더 문자열에 섞여 들어온 경우)
  [/((?:__Host-)?dart_session=)[^;\s"'<>]+/g, `$1${MASK}`],
  // scrypt 비밀번호 해시 (hash-password 출력 형식)
  [/scrypt:\d+:\d+:\d+:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+/g, MASK],
];

/** 문자열에서 비밀값을 가린다 */
export function maskString(input: string): string {
  let out = input;
  for (const secret of registeredSecrets) {
    if (out.includes(secret)) out = out.split(secret).join(MASK);
  }
  for (const [re, replacement] of SECRET_PATTERNS) {
    out = out.replace(re, replacement);
  }
  return out;
}

// ---------------------------------------------------------------------------
// DB 오류 가리기 (P2-M5, PD-54 — ADR-079)
// drizzle DrizzleQueryError 는 message 에 "Failed query: <sql>\nparams: <매개변수>" 를 담고, pg DatabaseError 의
// message·detail·where 에도 값이 들어간다 (예: 22P02 의 입력값, 23505 의 Key (x)=(값)). 질문·키워드·답변 텍스트가
// 매개변수로 묶인 쿼리가 실패하면 로그와 jobs.last_error 로 새므로, DB 오류는 이름·SQLSTATE·제약/테이블 이름만 남긴다.
// 로거는 넓게 번들되므로 drizzle·pg 를 import 하지 않고 모양으로 판단한다.
// ---------------------------------------------------------------------------

/** DB 오류를 대신하는 고정 문구 */
export const DB_ERROR_REDACTED_MESSAGE = '쿼리 실패(쿼리·매개변수 생략)';

/** 스키마 식별자 형태 (제약·테이블 이름). 아니면 버린다 */
const DB_IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_$]{0,62}$/;
/** SQLSTATE (5자) */
const SQLSTATE_RE = /^[0-9A-Z]{5}$/;
/** Node 시스템 오류 코드 (ECONNREFUSED·ETIMEDOUT 등). 사용자 데이터가 들어갈 수 없는 모양만 남긴다 */
const NODE_ERROR_CODE_RE = /^E[A-Z0-9_]{2,30}$/;
/** 오류 이름(생성자 이름) 형태 */
const ERROR_NAME_RE = /^[A-Za-z_$][\w$]{0,63}$/;

const ctorName = (e: object): string | null => {
  const name = (e as { constructor?: { name?: unknown } }).constructor?.name;
  return typeof name === 'string' ? name : null;
};

/** pg DatabaseError 모양인가 (생성자 이름 + 5자 SQLSTATE) */
function isPgDatabaseError(e: object): boolean {
  const code = (e as { code?: unknown }).code;
  return ctorName(e) === 'DatabaseError' && typeof code === 'string' && SQLSTATE_RE.test(code);
}

/**
 * 쿼리·매개변수·pg 메시지를 담을 수 있는 DB 오류인가 (drizzle·pg 를 import 하지 않는 덕 타이핑).
 * DrizzleQueryError, query 문자열 + params 를 가진 오류, pg DatabaseError 를 잡는다
 */
export function isDbError(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  if (ctorName(e) === 'DrizzleQueryError') return true;
  if (typeof (e as { query?: unknown }).query === 'string' && 'params' in e) return true;
  return isPgDatabaseError(e);
}

/** 오류 자신 또는 cause 에서 SQLSTATE 를 꺼낸다 (summaries/generate.ts 의 dbErrorCode 와 같은 규칙) */
function pickSqlState(e: object): string | null {
  const pick = (v: unknown): string | null => {
    if (typeof v !== 'object' || v === null) return null;
    const code = (v as { code?: unknown }).code;
    return typeof code === 'string' && SQLSTATE_RE.test(code) ? code : null;
  };
  return pick(e) ?? pick((e as { cause?: unknown }).cause);
}

/** 오류 자신 또는 cause 에서 식별자 형태의 필드(constraint·table)를 꺼낸다 */
function pickIdentifier(e: object, field: 'constraint' | 'table'): string | undefined {
  const pick = (v: unknown): string | undefined => {
    if (typeof v !== 'object' || v === null) return undefined;
    const value = (v as Record<string, unknown>)[field];
    return typeof value === 'string' && DB_IDENTIFIER_RE.test(value) ? value : undefined;
  };
  return pick(e) ?? pick((e as { cause?: unknown }).cause);
}

export interface RedactedDbError {
  name: string;
  message: string;
  code: string | null;
  constraint?: string;
  table?: string;
  /** SQLSTATE 가 없을 때만: cause 의 생성자 이름 (연결 오류 진단용, 메시지는 남기지 않는다) */
  causeName?: string;
  /** SQLSTATE 가 없을 때만: cause 의 Node 시스템 오류 코드 (예: ECONNREFUSED) */
  causeCode?: string;
}

/** 오류 객체의 이름: 생성자 이름 우선, 없으면 name. 식별자 모양이 아니면 null */
function safeErrorName(e: object): string | null {
  const raw = ctorName(e) ?? (e as { name?: unknown }).name;
  return typeof raw === 'string' && ERROR_NAME_RE.test(raw) ? raw : null;
}

/**
 * DB 오류를 로그·저장용으로 줄인다: 이름·고정 문구·SQLSTATE·제약/테이블 이름만 남기고
 * message·stack·query·params·detail·where·cause 의 메시지는 버린다.
 * SQLSTATE 가 없으면(연결 거부·풀 시간 초과·연결 끊김 등) cause 의 생성자 이름과 Node 시스템 오류 코드만 더 남겨
 * 장애와 버그를 구분할 수 있게 한다 (P2-M5 리뷰 F2). cause 의 메시지는 어떤 경우에도 남기지 않는다
 */
export function redactDbError(e: unknown): RedactedDbError {
  const obj = typeof e === 'object' && e !== null ? e : {};
  const name = safeErrorName(obj) ?? 'Error';
  const out: RedactedDbError = {
    name,
    message: DB_ERROR_REDACTED_MESSAGE,
    code: pickSqlState(obj),
  };
  const constraint = pickIdentifier(obj, 'constraint');
  if (constraint) out.constraint = constraint;
  const table = pickIdentifier(obj, 'table');
  if (table) out.table = table;
  const cause = (obj as { cause?: unknown }).cause;
  if (out.code === null && typeof cause === 'object' && cause !== null) {
    const causeName = safeErrorName(cause);
    if (causeName) out.causeName = causeName;
    const causeCode = (cause as { code?: unknown }).code;
    if (typeof causeCode === 'string' && NODE_ERROR_CODE_RE.test(causeCode)) {
      out.causeCode = causeCode;
    }
  }
  return out;
}

const MAX_DEPTH = 8;

/**
 * 임의의 값을 로그 출력용으로 직렬화 가능한 형태로 변환하면서 비밀값을 가린다.
 * - 민감한 필드명의 값은 통째로 MASK
 * - 문자열은 maskString 적용
 * - Error 는 name/message/stack/cause/code 로 풀어서 마스킹 (DB 오류는 redactDbError 로 줄인다)
 * - 순환 참조/과도한 깊이는 잘라낸다
 */
export function maskValue(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return maskString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (value instanceof URL) return maskString(value.toString());
  if (depth >= MAX_DEPTH) return '[depth-limit]';

  const obj = value as object;
  if (seen.has(obj)) return '[circular]';
  seen.add(obj);

  if (value instanceof Error) {
    // DB 오류는 쿼리·매개변수·pg 메시지를 담을 수 있으므로 이름·SQLSTATE·제약/테이블 이름만 남긴다 (PD-54)
    if (isDbError(value)) return { ...redactDbError(value) };
    const out: Record<string, unknown> = {
      name: value.name,
      message: maskString(value.message),
    };
    if (value.stack) out.stack = maskString(value.stack);
    const code = (value as { code?: unknown }).code;
    if (code !== undefined) out.code = maskValue(code, depth + 1, seen);
    if (value.cause !== undefined) out.cause = maskValue(value.cause, depth + 1, seen);
    return out;
  }
  if (Array.isArray(value)) return value.map((v) => maskValue(v, depth + 1, seen));
  if (value instanceof Uint8Array) return `[bytes:${value.byteLength}]`;

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] =
      isSensitiveKey(k) && v !== null && v !== undefined && v !== ''
        ? MASK
        : maskValue(v, depth + 1, seen);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 로거
// ---------------------------------------------------------------------------

export type LogFields = Record<string, unknown>;

export interface Logger {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
  /** 고정 필드를 덧붙인 하위 로거 */
  child(bindings: LogFields): Logger;
}

/** 로그 한 줄을 받아 출력하는 대상. 테스트에서 캡처용으로 교체한다. */
export type LogSink = (level: LogLevel, line: string) => void;

export const consoleSink: LogSink = (level, line) => {
  if (level === 'error' || level === 'warn') process.stderr.write(line + '\n');
  else process.stdout.write(line + '\n');
};

export interface CreateLoggerOptions {
  level?: LogLevel;
  bindings?: LogFields;
  sink?: LogSink;
  /** 타임스탬프용 시계 (테스트 결정성) */
  now?: () => Date;
}

export function createLogger(options: CreateLoggerOptions = {}): Logger {
  const minLevel = LEVEL_ORDER[options.level ?? 'info'];
  const sink = options.sink ?? consoleSink;
  const now = options.now ?? (() => new Date());
  const bindings = options.bindings ?? {};

  const write = (level: LogLevel, msg: string, fields?: LogFields) => {
    if (LEVEL_ORDER[level] < minLevel) return;
    const record = maskValue({
      ...bindings,
      ...fields,
      level,
      time: now().toISOString(),
      msg,
    });
    let line: string;
    try {
      line = JSON.stringify(record);
    } catch {
      line = JSON.stringify({
        level,
        time: now().toISOString(),
        msg: maskString(msg),
        note: 'unserializable fields',
      });
    }
    sink(level, line);
  };

  return {
    debug: (msg, fields) => write('debug', msg, fields),
    info: (msg, fields) => write('info', msg, fields),
    warn: (msg, fields) => write('warn', msg, fields),
    error: (msg, fields) => write('error', msg, fields),
    child: (extra) => createLogger({ ...options, bindings: { ...bindings, ...extra } }),
  };
}

/** 아무것도 출력하지 않는 로거 (테스트용) */
export const noopLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  child: () => noopLogger,
};
