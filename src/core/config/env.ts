// 프로세스별 환경 변수 스키마 (zod).
// - commonEnv: 웹·워커 공통 (비밀값 없음, DATABASE_URL 제외)
// - webEnv: 웹 프로세스 전용 (관리자 인증 관련)
// - workerEnv: 워커 전용. OpenDART 인증키, LLM 키, Slack 웹훅은 오직 여기에만 존재한다.
//   웹 프로세스는 외부 호출을 하지 않으므로 이 값들을 읽을 이유가 없다 (AC27, AC30).
// - APP_ENCRYPTION_KEY (M3, ADR-027): 설정 화면에서 저장하는 LLM API 키의 AES-256-GCM 키.
//   웹은 암호화만(src/core/llm-settings/secret-box.ts), 복호화는 워커만(src/core/llm/decrypt.ts) 한다.
//   선택 항목이다 — 없으면 키 저장이 412 로 거부되고 워커는 저장된 키를 쓰지 않는다.
//
// 참고: 이 모듈은 워커(Node)와 테스트(Vitest)에서도 로드되므로 'server-only' 를 import 하지 않는다
// ('server-only' 는 react-server 조건이 없는 일반 Node 에서 import 시 예외를 던진다).
// 대신 브라우저 번들에 포함되면 즉시 실패하도록 런타임 가드를 둔다.
// 웹 전용 진입점(src/server/**)에서 'server-only' 를 함께 import 한다.

import { z } from 'zod';
import { ConfigError } from '../shared/errors';
import { registerSecret } from '../shared/logger';
import { parseScryptHash } from '../shared/scrypt-format';

if (typeof window !== 'undefined') {
  throw new Error('env 모듈은 서버에서만 사용할 수 있습니다.');
}

export type EnvSource = Record<string, string | undefined>;

// ---------------------------------------------------------------------------
// 공용 파서 헬퍼
// ---------------------------------------------------------------------------

/** .env 의 빈 문자열을 "미설정"으로 취급 */
const emptyToUndefined = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);

const optionalString = z.preprocess(emptyToUndefined, z.string().optional());

const int = (def: number, min = 0, max = Number.MAX_SAFE_INTEGER) =>
  z.preprocess(emptyToUndefined, z.coerce.number().int().min(min).max(max).default(def));

const bool = (def: boolean) =>
  z.preprocess(
    emptyToUndefined,
    z
      .enum(['true', 'false', '1', '0', 'yes', 'no'])
      .default(def ? 'true' : 'false')
      .transform((v) => v === 'true' || v === '1' || v === 'yes'),
  );

const url = (def?: string) => {
  const base = z.url({ protocol: /^https?$/ });
  return z.preprocess(emptyToUndefined, def === undefined ? base : base.default(def));
};

/** http 를 허용하는 루프백 호스트 (로컬 테스트용 가짜 서버) */
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * https URL 만 허용하되, 루프백 호스트는 http 도 허용한다.
 * 외부 API(OpenDART)로 인증키가 평문 전송되는 것을 막는다.
 */
const httpsOrLoopbackUrl = (def: string) =>
  z.preprocess(
    emptyToUndefined,
    z
      .url({ protocol: /^https?$/ })
      .default(def)
      .refine(
        (v) => {
          // url() 실패 뒤에도 refine 이 실행되므로 파싱 불가 값은 예외 대신 false 로 처리한다
          if (!URL.canParse(v)) return false;
          const u = new URL(v);
          return (
            u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK_HOSTS.has(u.hostname))
          );
        },
        {
          message: 'https URL 이어야 합니다 (로컬 테스트용 localhost/127.0.0.1/[::1]만 http 허용).',
        },
      ),
  );

const postgresUrl = z.preprocess(
  emptyToUndefined,
  z.string().regex(/^postgres(ql)?:\/\//, 'postgres:// 형식의 접속 문자열이어야 합니다.'),
);

/** 'HH:MM' → 자정 이후 분 */
const hhmm = (def: string) =>
  z.preprocess(
    emptyToUndefined,
    z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'HH:MM 형식이어야 합니다.')
      .default(def)
      .transform((v) => {
        const [h, m] = v.split(':').map(Number) as [number, number];
        return h * 60 + m;
      }),
  );

/** ISO 요일 목록: '1-5' 또는 '1,3,5' (1=월 … 7=일) */
const isoWeekdays = (def: string) =>
  z.preprocess(
    emptyToUndefined,
    z
      .string()
      .default(def)
      .transform((v, ctx) => {
        const days = new Set<number>();
        for (const part of v.split(',').map((s) => s.trim())) {
          const range = /^([1-7])-([1-7])$/.exec(part);
          const single = /^([1-7])$/.exec(part);
          if (range) {
            const a = Number(range[1]);
            const b = Number(range[2]);
            if (a > b) {
              ctx.addIssue({ code: 'custom', message: `잘못된 요일 범위: ${part}` });
              return z.NEVER;
            }
            for (let d = a; d <= b; d++) days.add(d);
          } else if (single) {
            days.add(Number(single[1]));
          } else {
            ctx.addIssue({ code: 'custom', message: `잘못된 요일 표기: ${part}` });
            return z.NEVER;
          }
        }
        return [...days].sort((x, y) => x - y);
      }),
  );

/** '10,60,240' → [10, 60, 240] */
const intList = (def: string) =>
  z.preprocess(
    emptyToUndefined,
    z
      .string()
      .regex(/^\d+(\s*,\s*\d+)*$/, '쉼표로 구분된 정수 목록이어야 합니다.')
      .default(def)
      .transform((v) => v.split(',').map((s) => Number(s.trim()))),
  );

/**
 * APP_ENCRYPTION_KEY: 32바이트 키의 표준 base64(44자) 또는 hex(64자). 비어 있으면 미설정.
 * 형식이 틀리면 기동 오류 (메시지에 값을 넣지 않는다)
 */
export const APP_ENCRYPTION_KEY_RE = /^(?:[A-Za-z0-9+/]{43}=|[0-9A-Fa-f]{64})$/;

const encryptionKey = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .regex(
      APP_ENCRYPTION_KEY_RE,
      '32바이트 키의 base64(44자) 또는 hex(64자)여야 합니다. `openssl rand -base64 32` 로 생성하세요.',
    )
    .optional(),
);

// ---------------------------------------------------------------------------
// 스키마
// ---------------------------------------------------------------------------

export const LLM_PROVIDERS = ['none', 'ollama', 'anthropic', 'openai', 'mock'] as const;
export type LlmProviderName = (typeof LLM_PROVIDERS)[number];

/** 웹·워커 공통 (비밀값이 아닌 운영 파라미터 포함; 상태 화면 표시에 필요) */
export const commonEnvSchema = z.object({
  NODE_ENV: z.preprocess(
    emptyToUndefined,
    z.enum(['development', 'test', 'production']).default('development'),
  ),
  DATABASE_URL: postgresUrl,
  APP_BASE_URL: url('http://localhost:3000'),
  DART_VIEWER_URL_TEMPLATE: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .default('https://dart.fss.or.kr/dsaf001/main.do?rcpNo={rcept_no}')
      .refine((v) => v.includes('{rcept_no}') && /^https:\/\//.test(v), {
        message: 'https URL 이며 {rcept_no} 자리표시자를 포함해야 합니다.',
      }),
  ),
  LOG_LEVEL: z.preprocess(
    emptyToUndefined,
    z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  ),

  // 상태 화면·배너 계산에 필요한 비밀이 아닌 운영 파라미터
  DART_DAILY_SOFT_CAP: int(10000, 1),
  DART_QUOTA_RESET_HOUR_KST: int(0, 0, 23),
  POLL_PEAK_DAYS: isoWeekdays('1-5'),
  POLL_PEAK_START: hhmm('07:00'),
  POLL_PEAK_END: hhmm('20:00'),
  POLL_PEAK_INTERVAL_MIN: int(10, 1, 24 * 60),
  POLL_OFFPEAK_INTERVAL_MIN: int(60, 1, 24 * 60),
  POLL_LOOKBACK_DAYS: int(7, 1, 90),
  BACKFILL_DAYS: int(90, 1, 365),
  MASTER_SYNC_INTERVAL_DAYS: int(7, 1, 365),
  // 시장 구분(corp_cls) 일괄 갱신 주기 — 마지막 성공이 이보다 오래되면 스케줄러가 다시 실행한다
  MARKET_SYNC_INTERVAL_DAYS: int(7, 1, 365),
  LLM_PROVIDER: z.preprocess(emptyToUndefined, z.enum(LLM_PROVIDERS).default('none')),
  LLM_DAILY_CAP: int(50, 0),
  // 사업보고서 Q&A 일일 LLM 호출 상한 (P2-M3, KST 날짜·llm_call purpose 'qa_answer' 기준, 요약 상한과 별도).
  // 웹은 상태 화면 표시에, 워커는 상한 판정에 쓴다. 0 이면 모든 질문이 cap_exceeded 로 끝난다
  QA_DAILY_CAP: int(50, 0),
  ALLOW_MOCK_LLM: bool(false),
});

/** 웹 프로세스 전용 */
export const webEnvSchema = commonEnvSchema.extend({
  ADMIN_USERNAME: z.preprocess(emptyToUndefined, z.string().min(1).max(64)),
  // scripts/hash-password.ts 출력 형식: scrypt:N:r:p:salt(base64url):hash(base64url)
  ADMIN_PASSWORD_HASH: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .regex(
        /^scrypt:\d+:\d+:\d+:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/,
        '`pnpm hash-password` 로 생성한 값이어야 합니다.',
      )
      // 파라미터 범위·salt/hash 길이까지 기동 시점에 검증한다 (값은 메시지에 포함하지 않음)
      .refine((v) => parseScryptHash(v) !== null, {
        message:
          'scrypt 파라미터 또는 salt/hash 길이가 허용 범위를 벗어났습니다. `pnpm hash-password` 로 다시 생성하세요.',
      }),
  ),
  SESSION_SECRET: z.preprocess(emptyToUndefined, z.string().min(32, '32자 이상이어야 합니다.')),
  SESSION_TTL_HOURS: int(12, 1, 24 * 30),
  // 앞단에서 X-Forwarded-For 를 덧붙이는 신뢰하는 리버스 프록시 수.
  // 0(기본)이면 프록시 헤더를 무시하고 IP별 제한 없이 전역 상한(15분 100회)만 적용한다.
  TRUSTED_PROXY_HOPS: int(0, 0, 10),
  // LLM API 키 암호화 키 (웹은 암호화만 한다)
  APP_ENCRYPTION_KEY: encryptionKey,
  // 관리자 변경 요청(GET/HEAD 제외) 전역 상한: 60초 고정 윈도우당 횟수 (DB 기반, 프로세스 간 공유)
  ADMIN_MUTATION_RATE_LIMIT_PER_MIN: int(60, 1, 100000),
  // LLM 연결 테스트 상한: 제공자별 1시간 고정 윈도우당 횟수
  LLM_CONNECTION_TEST_RATE_LIMIT_PER_HOUR: int(10, 1, 100000),
});

/** 워커 프로세스 전용 (외부 호출에 필요한 모든 비밀값) */
export const workerEnvSchema = commonEnvSchema
  .extend({
    // OpenDART
    OPENDART_API_KEY: z.preprocess(
      emptyToUndefined,
      z.string().regex(/^[A-Za-z0-9]{40}$/, 'OpenDART 인증키는 40자 영숫자여야 합니다.'),
    ),
    // 인증키가 쿼리로 전송되므로 https 만 허용 (루프백만 http 예외)
    OPENDART_BASE_URL: httpsOrLoopbackUrl('https://opendart.fss.or.kr/api'),
    DART_HTTP_TIMEOUT_MS: int(15000, 1000),
    DART_MAX_RETRIES: int(3, 0, 10),
    DART_RETRY_BASE_MS: int(1000, 0),
    LIST_PAGE_COUNT: int(100, 1, 100),
    // 시장 구분 갱신 B 단계(company.json)의 실행당 최대 호출 수 (0 이면 B 단계 생략)
    MARKET_SYNC_MAX_COMPANY_CALLS: int(1000, 0, 10000),

    // 원문: 접수 24시간 미만 공시의 014 재시도 간격(분) — 10분, 30분, 2시간, 6시간, 24시간 (ADR-015)
    DOCUMENT_NOT_FOUND_RETRY_MIN: intList('10,30,120,360,1440'),
    // 원문 응답 크기 상한이자 압축 해제 총량 상한 (MB)
    DOCUMENT_MAX_ZIP_MB: int(50, 1, 500),

    // 사업보고서 (P2-M1)
    // 자동 탐색 사용 여부 (D3). false 면 새 탐색을 등록하지 않는다 (이미 등록된 보고서 원문 재등록은 계속)
    REPORT_DISCOVERY_ENABLED: bool(true),
    // 탐색 조회 기간(일): 최신 사업보고서와 직전 연도 정정까지 포함
    REPORT_DISCOVERY_LOOKBACK_DAYS: int(730, 365, 3650),
    // 사업보고서 1건의 문단 수 상한 (이벤트 공시 상한 20,000 은 그대로)
    REPORT_MAX_PARAGRAPHS: int(40000, 1000, 200000),
    // 사업보고서 청크·임베딩 색인 (P2-M2). false 면 색인 작업 핸들러와 색인 스윕을 두지 않는다
    // (작업은 등록되지만 실행되지 않고 보고서는 queued 로 남는다. GPU 부담을 미루거나 Ollama 가 없는 장비용)
    REPORT_INDEX_ENABLED: bool(true),

    // 재무 주요계정 일괄 적재 (P3-M1)
    // 스케줄러 자동 등록 여부. false 면 자동 등록만 멈춘다 (관리자 "재무 데이터 지금 갱신"은 계속 동작)
    FIN_BULK_ENABLED: bool(true),
    // 적재할 사업보고서 회계연도 수 (최신 L = KST 연도 − 1 부터 과거로). 첫 적재 호출 수 ≈ 상장사/100 × 이 값
    FIN_BULK_YEARS: int(5, 1, 10),
    // 최근 2개 연도({L, L − 1})를 다시 적재하는 주기(일). 정정 공시를 반영한다
    FIN_BULK_REFRESH_DAYS: int(7, 1, 365),
    // 관심 회사 전체 재무제표 자동 조회 (P3-M3). false 면 스케줄러 자동 등록만 멈춘다
    // (관리자 "전체 재무제표 불러오기"는 계속 동작). 연도 창·갱신 주기는 FIN_BULK_YEARS·FIN_BULK_REFRESH_DAYS 를 따른다
    FIN_FULL_ENABLED: bool(true),

    // 지분·주주 데이터 (P4-M1)
    // 관심 회사 지분 데이터 자동 갱신 여부. false 면 스케줄러 자동 등록만 멈춘다 (관리자 지분 갱신 요청은 계속 동작)
    OWNERSHIP_ENABLED: bool(true),
    // 대량보유 상황보고(majorstock) 자동 갱신 주기(일). 새 관련 공시가 들어오면 주기와 무관하게 갱신한다
    OWNERSHIP_REFRESH_DAYS: int(7, 1, 365),

    // Slack (비어 있으면 비활성)
    SLACK_WEBHOOK_URL: z.preprocess(emptyToUndefined, z.url({ protocol: /^https$/ }).optional()),
    SLACK_MAX_RETRIES: int(3, 0, 10),

    // LLM 공통
    // 설정 화면에서 저장한 API 키의 복호화 키 (웹과 같은 값)
    APP_ENCRYPTION_KEY: encryptionKey,
    LLM_MAX_INPUT_CHARS: int(30000, 1000),
    LLM_MAX_OUTPUT_TOKENS: int(2000, 100),
    // 요약 생성 1회 시간 제한. 로컬 모델 콜드 로드를 고려해 5분 (시간 초과는 재시도 없는 failed, ADR-009)
    LLM_TIMEOUT_MS: int(300000, 1000),

    // Anthropic
    ANTHROPIC_API_KEY: optionalString,
    ANTHROPIC_MODEL: z.preprocess(emptyToUndefined, z.string().default('claude-opus-5-5')),
    ANTHROPIC_EFFORT: z.preprocess(
      emptyToUndefined,
      z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('medium'),
    ),
    // 서버 측 폴백(beta) 요청 형식은 실호출로 검증되지 않아 기본 끔 (거부되면 요약이 영구 실패)
    ANTHROPIC_SERVER_FALLBACKS: bool(false),

    // OpenAI
    OPENAI_API_KEY: optionalString,
    OPENAI_MODEL: optionalString,

    // Ollama
    OLLAMA_BASE_URL: url('http://localhost:11434'),
    OLLAMA_MODEL: optionalString,
    OLLAMA_NUM_CTX: int(32768, 2048),
    // 임베딩 모델 (P2-M2, D11). report.embed_model 과 글자 그대로 비교하므로 바꾸면 모든 현재 보고서를 다시 임베딩한다
    OLLAMA_EMBED_MODEL: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .min(1)
        .max(200)
        .regex(/^\S+$/, '임베딩 모델 이름에는 공백을 쓸 수 없습니다.')
        .default('bge-m3'),
    ),

    // 워커 런타임
    WORKER_TICK_SEC: int(30, 1, 3600),
    WORKER_SIDE_CONCURRENCY: int(2, 1, 16),
    // 완료 작업(jobs) 보존 일수. 스케줄러 tick 이 기간이 지난 행을 배치 삭제한다
    JOB_RETENTION_SUCCEEDED_DAYS: int(14, 1, 3650),
    JOB_RETENTION_FAILED_DAYS: int(60, 1, 3650),
    // 생존 신호 파일 (컨테이너 healthcheck 용). 설정하면 스케줄러 tick 이 성공할 때마다 현재 시각을 쓴다.
    // 비어 있으면 쓰지 않는다 (개발 환경 기본). 절대 경로만 허용한다
    WORKER_HEARTBEAT_FILE: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .refine((v) => v.startsWith('/'), { message: '절대 경로여야 합니다.' })
        .optional(),
    ),
  })
  .superRefine((env, ctx) => {
    // M3 (ADR-027): 제공자 키·모델은 설정 화면(DB)에서도 지정할 수 있으므로 env 에 없다고 기동을 막지 않는다.
    // 누락은 사용 시점에 missing_key / missing_model 로 보고되고, 워커가 기동 시 llm.env_incomplete 를 경고한다.
    // mock 제공자의 허용 조건만 기동 시점에 강제한다.
    if (env.LLM_PROVIDER === 'mock' && env.NODE_ENV !== 'test' && !env.ALLOW_MOCK_LLM) {
      ctx.addIssue({
        code: 'custom',
        path: ['LLM_PROVIDER'],
        message: 'mock 은 NODE_ENV=test 또는 ALLOW_MOCK_LLM=1 일 때만 허용됩니다.',
      });
    }
  });

export type CommonEnv = z.infer<typeof commonEnvSchema>;
export type WebEnv = z.infer<typeof webEnvSchema>;
export type WorkerEnv = z.infer<typeof workerEnvSchema>;

// ---------------------------------------------------------------------------
// 파싱 (지연 + 캐시)
// ---------------------------------------------------------------------------

/** 검증 오류를 키 이름과 사유만으로 요약한다 (값은 절대 포함하지 않음) */
function formatIssues(error: z.ZodError): string {
  return error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
}

function parseWith<T extends z.ZodType>(schema: T, source: EnvSource, label: string): z.infer<T> {
  const result = schema.safeParse(source);
  if (!result.success) {
    throw new ConfigError(`${label} 환경 변수가 올바르지 않습니다 — ${formatIssues(result.error)}`);
  }
  return result.data;
}

/** 파싱된 env 에서 비밀값을 로거 마스킹 대상으로 등록 */
function registerEnvSecrets(env: Record<string, unknown>): void {
  for (const key of [
    'OPENDART_API_KEY',
    'ANTHROPIC_API_KEY',
    'OPENAI_API_KEY',
    'SLACK_WEBHOOK_URL',
    'SESSION_SECRET',
    'ADMIN_PASSWORD_HASH',
    'APP_ENCRYPTION_KEY',
  ]) {
    const v = env[key];
    if (typeof v === 'string') registerSecret(v);
  }
}

export function parseCommonEnv(source: EnvSource = process.env): CommonEnv {
  return parseWith(commonEnvSchema, source, '공통');
}

export function parseWebEnv(source: EnvSource = process.env): WebEnv {
  const env = parseWith(webEnvSchema, source, '웹');
  registerEnvSecrets(env);
  return env;
}

export function parseWorkerEnv(source: EnvSource = process.env): WorkerEnv {
  const env = parseWith(workerEnvSchema, source, '워커');
  registerEnvSecrets(env);
  return env;
}

let commonCache: CommonEnv | undefined;
let webCache: WebEnv | undefined;
let workerCache: WorkerEnv | undefined;

/** process.env 기반 공통 env (최초 호출 시 1회 파싱) */
export function getCommonEnv(): CommonEnv {
  return (commonCache ??= parseCommonEnv());
}

/** process.env 기반 웹 env (최초 호출 시 1회 파싱) */
export function getWebEnv(): WebEnv {
  return (webCache ??= parseWebEnv());
}

/** process.env 기반 워커 env (최초 호출 시 1회 파싱) */
export function getWorkerEnv(): WorkerEnv {
  return (workerCache ??= parseWorkerEnv());
}

/** 테스트 전용: 캐시 초기화 */
export function resetEnvCache(): void {
  commonCache = undefined;
  webCache = undefined;
  workerCache = undefined;
}
