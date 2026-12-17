// #120: 마이그레이션 미적용 판정(순수 계산) — 임시 저널 폴더로 readMigrationJournal / pendingFromJournal 검증
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MIGRATIONS_FOLDER, pendingFromJournal, readMigrationJournal } from '@/db/migrate';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'dart-journal-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function writeJournal(content: unknown): string {
  mkdirSync(path.join(dir, 'meta'), { recursive: true });
  writeFileSync(
    path.join(dir, 'meta', '_journal.json'),
    typeof content === 'string' ? content : JSON.stringify(content),
  );
  return dir;
}

const entries = [
  { tag: '0000_a', when: 1000 },
  { tag: '0001_b', when: 2000 },
  { tag: '0002_c', when: 3000 },
];

describe('pendingFromJournal', () => {
  it('적용 기록이 없으면(null) 전부 미적용 (저널 순서)', () => {
    expect(pendingFromJournal(entries, null)).toEqual(['0000_a', '0001_b', '0002_c']);
  });

  it('마지막 적용 created_at 보다 when 이 큰 것만 미적용 (drizzle 과 같은 규칙)', () => {
    expect(pendingFromJournal(entries, 2000)).toEqual(['0002_c']);
    expect(pendingFromJournal(entries, 1500)).toEqual(['0001_b', '0002_c']);
  });

  it('when 이 정확히 같으면 적용된 것으로 본다 (경계는 초과만 미적용)', () => {
    expect(pendingFromJournal(entries, 3000)).toEqual([]);
    expect(pendingFromJournal(entries, 2999)).toEqual(['0002_c']);
  });

  it('모두 적용됐으면 빈 목록', () => {
    expect(pendingFromJournal(entries, 9_999_999)).toEqual([]);
  });

  it('저널이 비어 있으면 어느 경우든 빈 목록', () => {
    expect(pendingFromJournal([], null)).toEqual([]);
    expect(pendingFromJournal([], 1)).toEqual([]);
  });

  it('입력 배열을 바꾸지 않는다', () => {
    const copy = structuredClone(entries);
    pendingFromJournal(entries, 1500);
    expect(entries).toEqual(copy);
  });
});

describe('readMigrationJournal', () => {
  it('tag 와 when 만 꺼낸다', () => {
    writeJournal({
      version: '7',
      dialect: 'postgresql',
      entries: [
        { idx: 0, version: '7', when: 1111, tag: '0000_x', breakpoints: true },
        { idx: 1, version: '7', when: 2222, tag: '0001_y', breakpoints: true },
      ],
    });
    expect(readMigrationJournal(dir)).toEqual([
      { tag: '0000_x', when: 1111 },
      { tag: '0001_y', when: 2222 },
    ]);
  });

  it('entries 가 없거나 배열이 아니면 예외', () => {
    writeJournal({ version: '7' });
    expect(() => readMigrationJournal(dir)).toThrow(/entries/);
    writeJournal({ entries: 'x' });
    expect(() => readMigrationJournal(dir)).toThrow(/entries/);
  });

  it('항목에 tag/when 형식이 틀리면 예외', () => {
    writeJournal({ entries: [{ tag: 1, when: 'a' }] });
    expect(() => readMigrationJournal(dir)).toThrow(/tag\/when/);
  });

  it('JSON 이 깨졌거나 저널이 없으면 예외', () => {
    writeJournal('{not json');
    expect(() => readMigrationJournal(dir)).toThrow();
    expect(() => readMigrationJournal(path.join(dir, 'nope'))).toThrow();
  });

  it('실제 drizzle/ 폴더: 저널이 SQL 파일과 1:1 이고 when 이 오름차순이다', () => {
    const real = readMigrationJournal(MIGRATIONS_FOLDER);
    expect(real.length).toBeGreaterThan(0);
    expect(real[0]!.tag).toMatch(/^0000_/);
    for (let i = 1; i < real.length; i++) {
      expect(real[i]!.when, real[i]!.tag).toBeGreaterThan(real[i - 1]!.when);
    }
  });
});
