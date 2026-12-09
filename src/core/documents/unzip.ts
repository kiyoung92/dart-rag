// 원문 ZIP 안전 해제 (워커 전용, 메모리 안에서만 — 디스크에 쓰지 않는다).
// - fflate 스트리밍 Unzip 으로 입력을 작은 조각으로 밀어 넣고, 실제로 풀린 바이트를 조각마다 센다.
//   엔트리별·누적 해제 크기가 maxUnzippedBytes 를 넘는 순간 중단한다 (헤더의 선언 크기는 믿지 않는다 — 압축 폭탄).
// - 엔트리 수(건너뛴 엔트리 포함)가 maxEntries 를 넘으면 거부한다.
// - 엔트리 이름 규칙: 디렉터리('/' 로 끝남)는 건너뛰고, 그 밖의 이름은
//   ^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$ 이고 '..' 을 포함하지 않아야 한다 ('/', '\', 드라이브 문자, 제어 문자,
//   절대 경로 모두 배제). 하나라도 어기면 문서 전체를 거부한다. 이 이름이 그대로 document_file.file_name 이 된다.
// - .xml / .htm / .html (대소문자 무시) 만 해제하고 나머지는 건너뛴다 (엔트리 수에는 포함).

import { Unzip, UnzipInflate, UnzipPassThrough, type UnzipFile } from 'fflate';

export type UnzipErrorCode =
  'zip_corrupt' | 'too_many_entries' | 'unzipped_too_large' | 'unsafe_entry_name' | 'no_entries';

export class SafeUnzipError extends Error {
  constructor(readonly code: UnzipErrorCode) {
    super(`원문 ZIP 을 해제할 수 없습니다 (${code}).`);
    this.name = 'SafeUnzipError';
  }
}

export interface SafeUnzipLimits {
  /** 해제 크기 상한 (엔트리별이자 누적, 바이트) */
  maxUnzippedBytes: number;
  /** 엔트리 수 상한 (기본 200) */
  maxEntries: number;
}

export interface UnzippedEntry {
  name: string;
  bytes: Uint8Array;
}

/** 입력을 밀어 넣는 조각 크기. 조각당 해제 결과가 커지지 않도록 작게 둔다 (deflate 최대 압축률 약 1032배) */
const PUSH_CHUNK_BYTES = 16 * 1024;

const ENTRY_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const EXTRACT_EXT_RE = /\.(xml|htm|html)$/i;

/** 엔트리 이름이 안전한지 (디렉터리 엔트리는 호출 전에 걸러진다) */
export function isSafeEntryName(name: string): boolean {
  return ENTRY_NAME_RE.test(name) && !name.includes('..');
}

export function safeUnzip(bytes: Uint8Array, limits: SafeUnzipLimits): UnzippedEntry[] {
  let entryCount = 0;
  let total = 0;
  let failure: SafeUnzipError | null = null;
  const collected: Array<{ name: string; chunks: Uint8Array[]; size: number; done: boolean }> = [];

  const fail = (code: UnzipErrorCode): never => {
    failure ??= new SafeUnzipError(code);
    throw failure;
  };

  const unzip = new Unzip((file: UnzipFile) => {
    if (failure) return;
    entryCount += 1;
    if (entryCount > limits.maxEntries) fail('too_many_entries');
    const name = file.name;
    // 디렉터리 엔트리는 건너뛴다
    if (name.endsWith('/')) return;
    if (!isSafeEntryName(name)) fail('unsafe_entry_name');
    if (!EXTRACT_EXT_RE.test(name)) return;
    // 같은 이름이 두 번 나오면(document_file 기본 키 충돌) 비정상 ZIP 으로 보고 거부한다
    if (collected.some((e) => e.name === name)) fail('unsafe_entry_name');

    const entry = { name, chunks: [] as Uint8Array[], size: 0, done: false };
    collected.push(entry);
    file.ondata = (err, data, final) => {
      if (failure) return;
      if (err) fail('zip_corrupt');
      if (data && data.byteLength > 0) {
        entry.size += data.byteLength;
        total += data.byteLength;
        if (entry.size > limits.maxUnzippedBytes || total > limits.maxUnzippedBytes) {
          file.terminate();
          fail('unzipped_too_large');
        }
        entry.chunks.push(data);
      }
      if (final) entry.done = true;
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  unzip.register(UnzipPassThrough);

  try {
    for (let offset = 0; offset < bytes.byteLength; offset += PUSH_CHUNK_BYTES) {
      const end = Math.min(offset + PUSH_CHUNK_BYTES, bytes.byteLength);
      unzip.push(bytes.subarray(offset, end), end === bytes.byteLength);
      if (failure) throw failure;
    }
    if (bytes.byteLength === 0) unzip.push(new Uint8Array(0), true);
  } catch (err) {
    if (err instanceof SafeUnzipError) throw err;
    if (failure) throw failure;
    // fflate 내부 오류 (손상된 deflate 스트림, 알 수 없는 압축 방식 등)
    throw new SafeUnzipError('zip_corrupt');
  }
  if (failure) throw failure;

  // 끝까지 풀리지 않은 엔트리는 잘린 ZIP 으로 본다
  if (collected.some((e) => !e.done)) throw new SafeUnzipError('zip_corrupt');
  if (collected.length === 0) throw new SafeUnzipError('no_entries');

  return collected.map((e) => {
    const out = new Uint8Array(e.size);
    let pos = 0;
    for (const c of e.chunks) {
      out.set(c, pos);
      pos += c.byteLength;
    }
    return { name: e.name, bytes: out };
  });
}
