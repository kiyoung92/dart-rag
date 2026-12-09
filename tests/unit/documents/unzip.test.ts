// M5-9: safeUnzip — 엔트리 수·해제 크기(실제 바이트)·이름 규칙, 디스크 쓰기 없음
import { zipSync, strToU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { SafeUnzipError, isSafeEntryName, safeUnzip } from '@/core/documents/unzip';
import {
  UNSAFE_NAMES,
  bombZip,
  corruptZip,
  garbageZip,
  lyingHeaderZip,
  makeZip,
  manyEntriesZip,
  unsafeNameZip,
  validZip,
} from '../../support/document-zip';

const MIB = 1024 * 1024;
const limits = { maxUnzippedBytes: 5 * MIB, maxEntries: 200 };

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    if (err instanceof SafeUnzipError) return err.code;
    throw err;
  }
  return 'no_error';
}

describe('safeUnzip: 정상', () => {
  it('엔트리 이름·바이트를 그대로 돌려준다', () => {
    const out = safeUnzip(validZip(), limits);
    expect(out.map((e) => e.name)).toEqual(['20260302000001.xml']);
    expect(new TextDecoder().decode(out[0]!.bytes)).toContain('<DOCUMENT>');
  });

  it('.xml/.htm/.html(대소문자 무시)만 해제하고 그 밖의 엔트리는 건너뛴다', () => {
    const out = safeUnzip(
      makeZip({
        'a.xml': '<P>가</P>',
        'b.HTM': '<p>나</p>',
        'c.html': '<p>다</p>',
        'img.jpg': new Uint8Array([1, 2, 3]),
        'readme.txt': '무시',
      }),
      limits,
    );
    expect(out.map((e) => e.name).sort()).toEqual(['a.xml', 'b.HTM', 'c.html']);
  });

  it('디렉터리 엔트리(끝이 /)는 건너뛴다', () => {
    const z = zipSync({ 'dir/': new Uint8Array(0), 'a.xml': strToU8('<P>가</P>') });
    expect(safeUnzip(z, limits).map((e) => e.name)).toEqual(['a.xml']);
  });
});

describe('safeUnzip: 엔트리 수', () => {
  it('200개는 통과, 201개는 too_many_entries', () => {
    expect(safeUnzip(manyEntriesZip(200), limits)).toHaveLength(200);
    expect(codeOf(() => safeUnzip(manyEntriesZip(201), limits))).toBe('too_many_entries');
  });

  it('건너뛴 엔트리(jpg 등)도 엔트리 수에 포함한다', () => {
    const entries: Record<string, Uint8Array> = {};
    for (let i = 0; i < 6; i++) entries[`i${i}.jpg`] = new Uint8Array([1]);
    entries['a.xml'] = strToU8('<P>가</P>');
    expect(codeOf(() => safeUnzip(zipSync(entries), { ...limits, maxEntries: 5 }))).toBe(
      'too_many_entries',
    );
  });
});

describe('safeUnzip: 해제 크기 (압축 폭탄)', () => {
  it('상한을 넘는 폭탄은 unzipped_too_large (압축본은 작다)', () => {
    const bomb = bombZip(20 * MIB);
    expect(bomb.byteLength).toBeLessThan(100 * 1024);
    expect(codeOf(() => safeUnzip(bomb, limits))).toBe('unzipped_too_large');
  });

  it('상한 이하의 큰 파일은 통과한다', () => {
    const out = safeUnzip(bombZip(2 * MIB), limits);
    expect(out[0]!.bytes.byteLength).toBe(2 * MIB);
  });

  it('헤더의 비압축 크기를 작게 속여도 실제 풀린 바이트로 막는다', () => {
    const lying = lyingHeaderZip(20 * MIB, 10);
    expect(codeOf(() => safeUnzip(lying, limits))).toBe('unzipped_too_large');
  });

  it('엔트리별 상한은 누적이기도 하다: 작은 엔트리 여럿의 합이 상한을 넘으면 거부', () => {
    const zip = makeZip({
      'a.xml': new Uint8Array(3 * MIB),
      'b.xml': new Uint8Array(3 * MIB),
    });
    expect(codeOf(() => safeUnzip(zip, limits))).toBe('unzipped_too_large');
  });
});

describe('safeUnzip: 엔트리 이름', () => {
  it.each(UNSAFE_NAMES.map((n) => [JSON.stringify(n), n]))(
    '위험한 이름 %s 는 unsafe_entry_name (문서 전체 거부)',
    (_label, name) => {
      expect(codeOf(() => safeUnzip(unsafeNameZip(name), limits))).toBe('unsafe_entry_name');
    },
  );

  it('isSafeEntryName: 영숫자 시작 + [A-Za-z0-9._-], 200자 이하, ".." 금지', () => {
    expect(isSafeEntryName('20260302000001.xml')).toBe(true);
    expect(isSafeEntryName('20260302000001_00760.xml')).toBe(true);
    expect(isSafeEntryName('a-b_c.d.html')).toBe(true);
    expect(isSafeEntryName('a'.repeat(200))).toBe(true);
    expect(isSafeEntryName('a'.repeat(201))).toBe(false);
    for (const n of UNSAFE_NAMES) expect(isSafeEntryName(n)).toBe(false);
    expect(isSafeEntryName('')).toBe(false);
  });
});

describe('safeUnzip: 손상·빈 ZIP', () => {
  it('잘린 ZIP 은 zip_corrupt', () => {
    expect(codeOf(() => safeUnzip(corruptZip(), limits))).toBe('zip_corrupt');
  });

  it('쓰레기 바이트(ZIP 시그니처만 있음)는 zip_corrupt 또는 no_entries 로 거부한다 (예외로 새지 않는다)', () => {
    const code = codeOf(() => safeUnzip(garbageZip(), limits));
    expect(['zip_corrupt', 'no_entries']).toContain(code);
  });

  it('추출 대상 엔트리가 하나도 없으면 no_entries', () => {
    expect(codeOf(() => safeUnzip(makeZip({ 'a.jpg': new Uint8Array([1]) }), limits))).toBe(
      'no_entries',
    );
  });

  it('같은 이름의 엔트리가 두 번 나오면 거부한다 (document_file 기본 키 충돌 방지)', () => {
    // fflate 의 zipSync 는 중복 키를 만들 수 없으므로 엔트리 이름을 바이트 수준에서 같게 바꾼다
    const z = zipSync({ 'a.xml': strToU8('<P>가</P>'), 'b.xml': strToU8('<P>나</P>') });
    const patched = z.slice();
    const bytes = new TextEncoder().encode('b.xml');
    const target = new TextEncoder().encode('a.xml');
    for (let i = 0; i + bytes.length <= patched.length; i++) {
      if (bytes.every((b, j) => patched[i + j] === b)) patched.set(target, i);
    }
    expect(codeOf(() => safeUnzip(patched, limits))).toBe('unsafe_entry_name');
  });
});
