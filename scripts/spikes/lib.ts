// 스파이크 스크립트 공용 유틸.
// - OPENDART_API_KEY 는 .env 에서 읽는다 (package.json 스크립트가 --env-file-if-exists=.env 로 로드).
// - 키는 어떤 출력(콘솔, 파일)에도 원문으로 남기지 않는다: 모든 출력은 maskString 을 거친다.
// - 결과물은 spikes-output/<spike>/ 아래에 기록한다 (.gitignore 대상).
// - 실제 API 호출은 SPIKE_MAX_CALLS(기본 400) 을 넘지 않도록 막는다.

import { mkdirSync, writeFileSync, existsSync, readFileSync, appendFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { maskString, registerSecret } from '../../src/core/shared/logger';
import { realSleep } from '../../src/core/shared/sleep';

export const OUTPUT_ROOT = path.resolve(process.cwd(), 'spikes-output');

/** 콘솔 출력 (항상 마스킹) */
export function log(...parts: unknown[]): void {
  const text = parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p, null, 2))).join(' ');
  console.log(maskString(text));
}

export function fatal(message: string): never {
  console.error(`\n[spike] 오류: ${maskString(message)}\n`);
  process.exit(1);
}

/** 필수 환경 변수를 읽는다. 없으면 안내 메시지와 함께 종료한다. */
export function requireEnv(name: string, hint: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    fatal(
      `${name} 가 설정되지 않았습니다.\n` +
        `  - 저장소 루트의 .env 파일에 ${name}=... 를 추가하세요 (.env.example 참고).\n` +
        `  - ${hint}`,
    );
  }
  registerSecret(value);
  return value;
}

/** OpenDART 인증키를 읽고 형식을 검사한다 (40자 영숫자) */
export function requireOpenDartKey(): string {
  const key = requireEnv(
    'OPENDART_API_KEY',
    '인증키는 https://opendart.fss.or.kr 에서 발급받을 수 있습니다 (40자 영숫자).',
  );
  if (!/^[A-Za-z0-9]{40}$/.test(key)) {
    fatal(
      'OPENDART_API_KEY 형식이 올바르지 않습니다 (40자 영숫자여야 합니다). 값은 출력하지 않습니다.',
    );
  }
  return key;
}

/** 키 지문 (sha256 앞 8자리) — 키 자체 대신 기록용 */
export function keyFingerprint(key: string): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 8);
}

// ---------------------------------------------------------------------------
// 출력 파일
// ---------------------------------------------------------------------------

export function outDir(spike: string): string {
  const dir = path.join(OUTPUT_ROOT, spike);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** JSON 파일 기록 (직렬화 후 마스킹) */
export function writeJson(spike: string, name: string, data: unknown): string {
  const file = path.join(outDir(spike), name);
  writeFileSync(file, maskString(JSON.stringify(data, null, 2)) + '\n', 'utf8');
  return file;
}

/** 원본 바이트 기록 (ZIP 등). 응답 본문에는 키가 포함되지 않는다. */
export function writeBytes(spike: string, name: string, bytes: Uint8Array): string {
  const file = path.join(outDir(spike), name);
  writeFileSync(file, bytes);
  return file;
}

export function readJsonIfExists<T>(file: string): T | undefined {
  if (!existsSync(file)) return undefined;
  return JSON.parse(readFileSync(file, 'utf8')) as T;
}

// ---------------------------------------------------------------------------
// 인자 파싱
// ---------------------------------------------------------------------------

/** --name=value / --name value / --flag 형식. 반복 인자는 배열로 모은다. */
export function parseArgs(argv = process.argv.slice(2)): Map<string, string[]> {
  const args = new Map<string, string[]>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    let name: string;
    let value: string;
    if (eq >= 0) {
      name = a.slice(2, eq);
      value = a.slice(eq + 1);
    } else {
      name = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        value = next;
        i++;
      } else {
        value = 'true';
      }
    }
    args.set(name, [...(args.get(name) ?? []), value]);
  }
  return args;
}

export function argInt(args: Map<string, string[]>, name: string, def: number): number {
  const v = args.get(name)?.at(-1);
  if (v === undefined) return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) fatal(`--${name} 는 0 이상 정수여야 합니다.`);
  return n;
}

// ---------------------------------------------------------------------------
// OpenDART 호출
// ---------------------------------------------------------------------------

export const OPENDART_BASE_URL = (
  process.env.OPENDART_BASE_URL?.trim() || 'https://opendart.fss.or.kr/api'
).replace(/\/$/, '');

/** 0 이상 정수 환경 변수. 비어 있으면 기본값, 형식이 틀리면 종료한다. */
function envNonNegativeInt(name: string, def: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return def;
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
    fatal(`${name} 는 0 이상 정수여야 합니다 (현재 값: ${raw}).`);
  }
  return Number(raw);
}

const MAX_CALLS = envNonNegativeInt('SPIKE_MAX_CALLS', 400);
const CALL_GAP_MS = envNonNegativeInt('SPIKE_CALL_GAP_MS', 300);
let callCount = 0;

export interface DartResponse {
  endpoint: string;
  httpStatus: number;
  contentType: string;
  bytes: Uint8Array;
  durationMs: number;
}

export function callsMade(): number {
  return callCount;
}

/** ZIP 시그니처 'PK\x03\x04' 여부 */
export function isZip(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  );
}

/**
 * OpenDART GET 호출. 호출 간 간격을 두고, 호출 로그(키 제외)를 calls.jsonl 에 남긴다.
 * 네트워크 오류는 그대로 throw (스파이크이므로 재시도하지 않음).
 */
export async function dartGet(
  spike: string,
  key: string,
  endpoint: string,
  params: Record<string, string | number | undefined>,
): Promise<DartResponse> {
  if (callCount >= MAX_CALLS)
    fatal(`SPIKE_MAX_CALLS(${MAX_CALLS}) 를 초과했습니다. 호출을 중단합니다.`);
  if (callCount > 0) await realSleep(CALL_GAP_MS);
  callCount++;

  const url = new URL(`${OPENDART_BASE_URL}/${endpoint}`);
  url.searchParams.set('crtfc_key', key);
  for (const [k, v] of Object.entries(params))
    if (v !== undefined) url.searchParams.set(k, String(v));

  const started = Date.now();
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  const bytes = new Uint8Array(await res.arrayBuffer());
  const durationMs = Date.now() - started;
  const contentType = res.headers.get('content-type') ?? '';

  const logged = { ...params };
  appendFileSync(
    path.join(outDir(spike), 'calls.jsonl'),
    maskString(
      JSON.stringify({
        at: new Date().toISOString(),
        endpoint,
        params: logged,
        httpStatus: res.status,
        contentType,
        bytes: bytes.byteLength,
        durationMs,
        zip: isZip(bytes),
      }),
    ) + '\n',
  );
  return { endpoint, httpStatus: res.status, contentType, bytes, durationMs };
}

export interface DartJsonStatus {
  status?: string;
  message?: string;
  [k: string]: unknown;
}

/** 응답 바이트를 JSON 으로 해석 (실패 시 undefined) */
export function tryParseJson<T = DartJsonStatus>(bytes: Uint8Array): T | undefined {
  try {
    return JSON.parse(new TextDecoder('utf-8').decode(bytes)) as T;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// 인코딩 판별
// ---------------------------------------------------------------------------

export interface DecodedText {
  encoding: 'utf-8' | 'utf-8-bom' | 'utf-16le' | 'utf-16be' | 'euc-kr';
  /** 인코딩 판별 근거 */
  reason: string;
  /** XML 선언에 적힌 encoding (있다면) */
  declared: string | null;
  text: string;
}

/** BOM → XML 선언 → UTF-8 유효성 → EUC-KR 폴백 순으로 판별 */
export function decodeBytes(bytes: Uint8Array): DecodedText {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 200));
  const declMatch = /<\?xml[^>]*encoding\s*=\s*["']([^"']+)["']/i.exec(head);
  const declared = declMatch?.[1]?.toLowerCase() ?? null;

  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return {
      encoding: 'utf-8-bom',
      reason: 'BOM',
      declared,
      text: new TextDecoder('utf-8').decode(bytes.subarray(3)),
    };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return {
      encoding: 'utf-16le',
      reason: 'BOM',
      declared,
      text: new TextDecoder('utf-16le').decode(bytes.subarray(2)),
    };
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return {
      encoding: 'utf-16be',
      reason: 'BOM',
      declared,
      text: new TextDecoder('utf-16be').decode(bytes.subarray(2)),
    };
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return {
      encoding: 'utf-8',
      reason: declared ? `declared=${declared}; valid utf-8` : 'valid utf-8',
      declared,
      text,
    };
  } catch {
    return {
      encoding: 'euc-kr',
      reason: declared ? `declared=${declared}; invalid utf-8 → euc-kr` : 'invalid utf-8 → euc-kr',
      declared,
      text: new TextDecoder('euc-kr').decode(bytes),
    };
  }
}

// ---------------------------------------------------------------------------
// 날짜
// ---------------------------------------------------------------------------

export { toKstDate, addKstDays, toCompactDate } from '../../src/core/shared/kst';

/** 실행 종료 시 요약 출력 */
export function finish(spike: string, summaryFile: string): void {
  log(
    `\n[${spike}] 완료 — API 호출 ${callCount}회. 결과: ${path.relative(process.cwd(), summaryFile)}`,
  );
}
