// M6-24 (DB 3): loadSource 는 요약 입력에 쓰일 수 있는 앞부분만 읽는다.
// 불변식: buildSummaryInput(prefix 읽기) 결과(user, truncated, includedParagraphs, sourceTextSha256, inputChars)가
// 전체를 읽은 결과와 모든 maxChars 에서 같다. 큰 문서는 일부 행만 읽는다.
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
  // 행 단위 동등성: 앞부분 읽기는 전체 읽기의 앞쪽 접두와 필드·순서까지 완전히 같다 (텍스트 포함)
  expect(prefix.paragraphs, `maxChars=${maxChars} 행 접두`).toEqual(
    full.paragraphs.slice(0, prefix.paragraphs.length),
  );
  expect(prefix.files, `maxChars=${maxChars} 파일`).toEqual(full.files);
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

interface PlanNode {
  'Node Type': string;
  Output?: string[];
  Plans?: PlanNode[];
}

function collectNodes(node: PlanNode, out: PlanNode[] = []): PlanNode[] {
  out.push(node);
  for (const child of node.Plans ?? []) collectNodes(child, out);
  return out;
}

/** 캡처한 SQL 의 EXPLAIN (VERBOSE) 계획 노드를 모두 펼쳐 돌려준다 */
async function explainNodes(query: SQL): Promise<PlanNode[]> {
  const res = await db.execute(sql`EXPLAIN (VERBOSE, FORMAT JSON) ${query}`);
  const row = res.rows[0] as { 'QUERY PLAN': Array<{ Plan: PlanNode }> | string };
  const doc =
    typeof row['QUERY PLAN'] === 'string' ? JSON.parse(row['QUERY PLAN']) : row['QUERY PLAN'];
  return collectNodes((doc as Array<{ Plan: PlanNode }>)[0]!.Plan);
}

/** Sort / WindowAgg 노드의 출력 열에 문단 텍스트(…text)가 실려 있으면 그 열 목록을 돌려준다 */
function textCarriedBySortOrWindow(nodes: PlanNode[]): string[] {
  return nodes
    .filter((n) => n['Node Type'] === 'Sort' || n['Node Type'] === 'WindowAgg')
    .flatMap((n) => (n.Output ?? []).filter((o) => /(^|\.)text$/.test(o)));
}

describe('M6 이월(DB LOW 2): loadSource 계획 — 창 함수 정렬에 text 를 싣지 않는다', () => {
  async function seedWide(): Promise<string> {
    const rceptNo = await seedDoc([{ fileName: 'a.xml', seq: 0, texts: ['seed'] }]);
    await db.execute(sql`DELETE FROM document_paragraph WHERE rcept_no = ${rceptNo}`);
    await db.execute(sql`
      INSERT INTO document_paragraph (rcept_no, file_name, para_id, seq, kind, text, char_start, char_end)
      SELECT ${rceptNo}, 'a.xml', 'p' || lpad(g::text, 5, '0'), g, 'para',
             lpad(g::text, 200, '문'), g * 201, g * 201 + 200
      FROM generate_series(0, 4999) g
    `);
    await db.execute(sql`ANALYZE document_paragraph`);
    return rceptNo;
  }

  /** loadSource 가 보낸 두 번째 문장(문단 쿼리)을 캡처한다 */
  async function captureParagraphQuery(rceptNo: string, maxChars: number): Promise<SQL> {
    const spy = vi.spyOn(db, 'execute');
    await loadSource(db, rceptNo, maxChars);
    const calls = spy.mock.calls.map((c) => c[0] as SQL);
    expect(calls).toHaveLength(2);
    return calls[1]!;
  }

  it('Sort·WindowAgg 의 출력에 text 가 없고, text 는 선택된 문단만 PK 인덱스로 읽는다', async () => {
    const rceptNo = await seedWide();
    const query = await captureParagraphQuery(rceptNo, 30000);
    const nodes = await explainNodes(query);
    // 비어 있는 검사로 통과하지 않도록 창 함수와 정렬 노드가 실제로 있어야 한다
    expect(nodes.some((n) => n['Node Type'] === 'WindowAgg')).toBe(true);
    expect(nodes.some((n) => n['Node Type'] === 'Sort')).toBe(true);
    expect(textCarriedBySortOrWindow(nodes)).toEqual([]);
    // 선택된 문단의 text 는 상관 서브쿼리(별칭 p2)가 PK 인덱스 탐색으로 읽는다.
    // (바닥의 p 스캔은 힙 튜플 전체를 내보내지만 Sort 에는 좁은 열만 올라간다 — 위 단언)
    const textReaders = nodes.filter((n) => (n.Output ?? []).includes('p2.text'));
    expect(textReaders.length).toBeGreaterThan(0);
    for (const n of textReaders) expect(n['Node Type']).toBe('Index Scan');
  });

  it('음성 대조: 이전 형태(text 를 같은 부질의에서 함께 읽음)는 이 검사에 걸린다', async () => {
    const rceptNo = await seedWide();
    const old = sql`
      SELECT file_name, para_id, text FROM (
        SELECT p.file_name, p.para_id, p.text, f.seq AS fseq, p.seq AS pseq,
               coalesce(sum(p.char_end - p.char_start) OVER (
                 ORDER BY f.seq, f.file_name, p.seq
                 ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
               ), 0) AS before
        FROM document_paragraph p
        JOIN document_file f ON f.rcept_no = p.rcept_no AND f.file_name = p.file_name
        WHERE p.rcept_no = ${rceptNo}
      ) w
      WHERE w.before <= ${30000}
      ORDER BY w.fseq, w.file_name, w.pseq
    `;
    expect(textCarriedBySortOrWindow(await explainNodes(old)).length).toBeGreaterThan(0);
  });

  it('행 수준 동등성: 선택된 문단의 text 가 전체 읽기와 글자까지 같다 (넓은 문단, 여러 상한)', async () => {
    const rceptNo = await seedWide();
    for (const m of [0, 200, 201, 202, 30000, 100_000, 5_000_000]) {
      await expectSameInput(rceptNo, m);
    }
  });
});
