// M6-24 (DB 3): loadSource 는 요약 입력에 쓰일 수 있는 앞부분만 읽는다.
// 불변식: buildSummaryInput(prefix 읽기) 결과(user, truncated, includedParagraphs, sourceTextSha256, inputChars)가
// 전체를 읽은 결과와 모든 maxChars 에서 같다. 큰 문서는 일부 행만 읽는다.
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { loadSource } from '@/core/summaries/generate';
import { buildSummaryInput } from '@/core/summaries/prompt';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { seedAlert } from '../../support/slack';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-03-03T01:00:00.000Z');

beforeEach(async () => truncateAll(db));
afterAll(async () => close());

interface FileSpec {
  fileName: string;
  seq: number;
  /** 문단 텍스트 목록 */
  texts: string[];
}

async function seedDoc(files: FileSpec[]): Promise<string> {
  const a = await seedAlert(db, clock, { corpCode: '00000001' });
  await db.execute(sql`
    INSERT INTO filing_document (rcept_no, status, created_at, updated_at, fetched_at, extractor_version)
    VALUES (${a.rceptNo}, 'fetched', now(), now(), now(), 1)
  `);
  for (const f of files) {
    await db.execute(sql`
      INSERT INTO document_file (rcept_no, file_name, seq, encoding, text_sha256, char_count)
      VALUES (${a.rceptNo}, ${f.fileName}, ${f.seq}, 'utf-8', ${'a'.repeat(64)}, 0)
    `);
    let offset = 0;
    for (const [i, text] of f.texts.entries()) {
      const start = i === 0 ? 0 : offset + 1;
      offset = start + text.length;
      await db.execute(sql`
        INSERT INTO document_paragraph (rcept_no, file_name, para_id, seq, kind, text, char_start, char_end)
        VALUES (${a.rceptNo}, ${f.fileName}, ${'p' + String(i).padStart(5, '0')}, ${i}, 'para', ${text}, ${start}, ${offset})
      `);
    }
  }
  return a.rceptNo;
}

/** 이전 방식(전체 읽기)과 같은 쿼리 — 동등성 기준 */
async function loadFull(rceptNo: string) {
  const filesRes = await db.execute(sql`
    SELECT file_name, seq FROM document_file WHERE rcept_no = ${rceptNo} ORDER BY seq, file_name
  `);
  const parasRes = await db.execute(sql`
    SELECT p.file_name, p.para_id, p.text
    FROM document_paragraph p
    JOIN document_file f ON f.rcept_no = p.rcept_no AND f.file_name = p.file_name
    WHERE p.rcept_no = ${rceptNo}
    ORDER BY f.seq, f.file_name, p.seq
  `);
  return {
    files: (filesRes.rows as Array<{ file_name: string; seq: number | string }>).map((f) => ({
      fileName: f.file_name,
      seq: Number(f.seq),
    })),
    paragraphs: (parasRes.rows as Array<{ file_name: string; para_id: string; text: string }>).map(
      (p) => ({ fileName: p.file_name, paraId: p.para_id, text: p.text }),
    ),
  };
}

async function expectSameInput(rceptNo: string, maxChars: number) {
  const full = await loadFull(rceptNo);
  const prefix = await loadSource(db, rceptNo, maxChars);
  const a = buildSummaryInput(full.files, full.paragraphs, maxChars);
  const b = buildSummaryInput(prefix.files, prefix.paragraphs, maxChars);
  expect(b.user, `maxChars=${maxChars} user`).toBe(a.user);
  expect(b.truncated, `maxChars=${maxChars} truncated`).toBe(a.truncated);
  expect(b.sourceTextSha256, `maxChars=${maxChars} sha`).toBe(a.sourceTextSha256);
  expect(b.inputChars, `maxChars=${maxChars} inputChars`).toBe(a.inputChars);
  expect(b.includedParagraphs.map((p) => `${p.fileName}:${p.paraId}`)).toEqual(
    a.includedParagraphs.map((p) => `${p.fileName}:${p.paraId}`),
  );
  return { fullCount: full.paragraphs.length, prefixCount: prefix.paragraphs.length };
}

describe('M6-24: loadSource 앞부분 읽기 == 전체 읽기 (요약 입력 동일)', () => {
  it('작은 문서: maxChars 를 0 부터 문서 전체 길이 이상까지 모두 훑어도 입력이 같다 (경계 포함)', async () => {
    const rceptNo = await seedDoc([
      {
        fileName: '20260302000001.xml',
        seq: 0,
        texts: ['가', '나다', '<script>x</script>', '라마바사', '1,000,000주', 'A'.repeat(30)],
      },
      { fileName: '20260302000001_00760.xml', seq: 1, texts: ['첨부', '첨부 문단 둘'] },
    ]);
    const total = (await loadFull(rceptNo)).paragraphs.reduce((n, p) => n + p.text.length + 12, 0);
    for (let m = 0; m <= total + 20; m++) await expectSameInput(rceptNo, m);
  });

  it('파일 seq 순서가 파일명 순서와 다르면 seq 순서를 따른다 (b 가 seq 0, a 가 seq 1)', async () => {
    const rceptNo = await seedDoc([
      { fileName: 'a.xml', seq: 1, texts: ['a 파일 첫 문단', 'a 파일 둘째'] },
      { fileName: 'b.xml', seq: 0, texts: ['b 파일 첫 문단', 'b 파일 둘째'] },
    ]);
    for (const m of [0, 10, 25, 40, 60, 100, 1000]) await expectSameInput(rceptNo, m);
    const prefix = await loadSource(db, rceptNo, 1000);
    expect(prefix.paragraphs.map((p) => p.fileName)).toEqual(['b.xml', 'b.xml', 'a.xml', 'a.xml']);
    expect(prefix.files.map((f) => f.fileName)).toEqual(['b.xml', 'a.xml']);
  });

  it('최소 길이(1자) 문단이 많아도 같다 (줄 길이 ≥ 텍스트 길이 + 3 의 근거를 가장 빡빡하게 검증)', async () => {
    const rceptNo = await seedDoc([
      { fileName: 'a.xml', seq: 0, texts: Array.from({ length: 300 }, (_, i) => String(i % 10)) },
    ]);
    for (const m of [0, 1, 5, 6, 7, 50, 99, 100, 101, 400, 800, 1200, 3000]) {
      await expectSameInput(rceptNo, m);
    }
  });

  it('큰 문서(2만 문단): 상한이 작으면 앞부분 일부만 읽고, 결과는 전체 읽기와 같다', async () => {
    const rceptNo = await seedDoc([{ fileName: 'a.xml', seq: 0, texts: ['seed'] }]);
    // 2만 문단을 SQL 로 채운다 (문단당 약 60자)
    await db.execute(sql`DELETE FROM document_paragraph WHERE rcept_no = ${rceptNo}`);
    await db.execute(sql`
      INSERT INTO document_paragraph (rcept_no, file_name, para_id, seq, kind, text, char_start, char_end)
      SELECT ${rceptNo}, 'a.xml', 'p' || lpad(g::text, 5, '0'), g, 'para',
             lpad(g::text, 60, '문'), g * 61, g * 61 + 60
      FROM generate_series(0, 19999) g
    `);
    const small = await expectSameInput(rceptNo, 5000);
    expect(small.fullCount).toBe(20000);
    // 5000자 상한이면 줄 길이 ≥ 63 이므로 최대 80여 개 + 넘치는 1개 정도만 읽는다
    expect(small.prefixCount).toBeLessThanOrEqual(90);
    expect(small.prefixCount).toBeGreaterThanOrEqual(78);
    const mid = await expectSameInput(rceptNo, 100_000);
    expect(mid.prefixCount).toBeLessThan(2000);
    // 문서보다 큰 상한이면 전부 읽는다
    const all = await expectSameInput(rceptNo, 5_000_000);
    expect(all.prefixCount).toBe(20000);
  });

  it('문단이 없으면 빈 결과, 그리고 입력도 같다', async () => {
    const rceptNo = await seedDoc([{ fileName: 'a.xml', seq: 0, texts: [] }]);
    const prefix = await loadSource(db, rceptNo, 1000);
    expect(prefix.paragraphs).toEqual([]);
    expect(prefix.files).toEqual([{ fileName: 'a.xml', seq: 0 }]);
    await expectSameInput(rceptNo, 1000);
  });

  it('음수·소수 maxChars 는 안전하게 처리된다 (0 으로 올림/내림, 오류 없음)', async () => {
    const rceptNo = await seedDoc([{ fileName: 'a.xml', seq: 0, texts: ['가나다', '라마바'] }]);
    await expect(loadSource(db, rceptNo, -5)).resolves.toBeDefined();
    await expect(loadSource(db, rceptNo, 7.9)).resolves.toBeDefined();
    const a = await loadSource(db, rceptNo, 7.9);
    const b = await loadSource(db, rceptNo, 7);
    expect(a.paragraphs).toEqual(b.paragraphs);
  });
});
