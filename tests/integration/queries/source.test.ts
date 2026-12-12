// M5-24/M5-25: getSource — 인용 선택·하이라이트 범위, 파일 선택(P7), 상태별 응답, 404, 외부 인용 무시, 공개 읽기(외부 호출 없음)
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { citation } from '@/db/schema/summaries';
import {
  SOURCE_VIEWER_MAX_CHARS,
  SOURCE_VIEWER_MAX_PARAGRAPHS,
  getSource,
  getSourceTitle,
} from '@/server/queries/source';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { seedCorps } from '../../support/ingestion';
import { seedAlert } from '../../support/slack';
import { seedDocument, seedSummary } from '../../support/summary-seed';
import { installWebDeps, uninstallWebDeps } from '../../support/web';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-03-03T01:00:00.000Z');

beforeEach(async () => {
  clock.set('2026-03-03T01:00:00.000Z');
  await truncateAll(db);
  await installWebDeps({ db, clock });
  await seedCorps(db, 2);
});
afterEach(() => uninstallWebDeps());
afterAll(async () => close());

const MAIN = '20260302000001.xml';
const ATT = '20260302000001_00760.xml';
const P0 = '유상증자 결정';
const P1 = '보통주식 1,000,000주를 발행합니다.';
const P2 = '발행가액 | 5,000원';
const A0 = '첨부 문서의 첫 문단입니다.';
const A1 = '첨부 문서의 둘째 문단은 <script>alert(1)</script> 을 포함합니다.';

async function seedFetched(over: { files?: 'one' | 'two' } = {}) {
  const a = await seedAlert(db, clock, {
    corpCode: '00000001',
    reportNm: '주요사항보고서(유상증자결정)',
  });
  const files = [
    {
      fileName: MAIN,
      paragraphs: [
        { kind: 'heading' as const, text: P0 },
        { kind: 'para' as const, text: P1 },
        { kind: 'table_row' as const, text: P2 },
      ],
    },
    ...(over.files === 'two' ? [{ fileName: ATT, paragraphs: [{ text: A0 }, { text: A1 }] }] : []),
  ];
  await seedDocument(db, a.rceptNo, 'fetched', files);
  const idx1 = P1.indexOf('1,000,000주를');
  const q1 = '1,000,000주를';
  const qA = '<script>alert(1)</script>';
  const idxA = A1.indexOf(qA);
  const s = await seedSummary(db, a.rceptNo, {
    status: 'ready',
    provider: 'mock',
    bullets: [
      {
        text: '요약 1',
        citations: [
          {
            fileName: MAIN,
            paraId: 'p00001',
            charStart: idx1,
            charEnd: idx1 + q1.length,
            quote: q1,
          },
        ],
      },
      ...(over.files === 'two'
        ? [
            {
              text: '요약 2',
              citations: [
                {
                  fileName: ATT,
                  paraId: 'p00001',
                  charStart: idxA,
                  charEnd: idxA + qA.length,
                  quote: qA,
                },
              ],
            },
          ]
        : []),
    ],
  });
  return { ...a, cites: s.citationIds.flat(), q1, qA };
}

describe('404 / 상태별 응답', () => {
  it('14자리 숫자가 아니거나 없는 공시는 null (페이지는 404)', async () => {
    expect(await getSource('1234')).toBeNull();
    expect(await getSource('abcdefghijklmn')).toBeNull();
    expect(await getSource('2026030200000x')).toBeNull();
    expect(await getSource('202603020000011')).toBeNull();
    expect(await getSource('')).toBeNull();
    expect(await getSource('20269999999999')).toBeNull();
  });

  it('요약 행 없이 원문 행도 없으면 status null, 파일·문단 없음, DART 링크는 있다', async () => {
    const a = await seedAlert(db, clock, { corpCode: '00000001' });
    const s = await getSource(a.rceptNo);
    expect(s).toMatchObject({
      rceptNo: a.rceptNo,
      status: null,
      files: [],
      selectedFile: null,
      paragraphs: [],
      highlight: null,
      dartViewerUrl: `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${a.rceptNo}`,
    });
  });

  it.each(['pending', 'deferred_cap', 'not_found', 'extract_failed'] as const)(
    '원문이 %s 이면 상태만 돌려주고 파일·문단·하이라이트는 비어 있다',
    async (status) => {
      const a = await seedAlert(db, clock, { corpCode: '00000001' });
      await seedDocument(db, a.rceptNo, status);
      // 인용이 있어도 (비정상 상태) 원문이 없으면 하이라이트하지 않는다
      const s = await getSource(a.rceptNo, { cite: 1 });
      expect(s).toMatchObject({
        status,
        files: [],
        selectedFile: null,
        paragraphs: [],
        highlight: null,
      });
    },
  );

  it('공시 메타: 회사·정규화된 보고서명', async () => {
    const f = await seedFetched();
    const s = (await getSource(f.rceptNo))!;
    expect(s.corpName).toBe('회사1');
    expect(s.reportNm).toBe('주요사항보고서(유상증자결정)');
  });
});

describe('인용 없이 열기: 문서를 처음부터 (P7: 첫 파일의 모든 문단)', () => {
  it('첫 파일(seq 0)의 문단 전체를 순서대로, 하이라이트 없이', async () => {
    const f = await seedFetched({ files: 'two' });
    const s = (await getSource(f.rceptNo))!;
    expect(s.status).toBe('fetched');
    expect(s.selectedFile).toBe(MAIN);
    expect(s.files).toEqual([
      { fileName: MAIN, seq: 0, paragraphCount: 3 },
      { fileName: ATT, seq: 1, paragraphCount: 2 },
    ]);
    expect(s.paragraphs).toEqual([
      { paraId: 'p00000', kind: 'heading', text: P0 },
      { paraId: 'p00001', kind: 'para', text: P1 },
      { paraId: 'p00002', kind: 'table_row', text: P2 },
    ]);
    expect(s.highlight).toBeNull();
  });
});

describe('cite: 하이라이트 (M5-24)', () => {
  it('인용의 파일·문단·범위가 하이라이트가 되고 범위가 인용 구절과 정확히 같다', async () => {
    const f = await seedFetched();
    const s = (await getSource(f.rceptNo, { cite: f.cites[0]! }))!;
    expect(s.highlight).toMatchObject({
      fileName: MAIN,
      paraId: 'p00001',
      citationId: f.cites[0],
    });
    const para = s.paragraphs.find((p) => p.paraId === s.highlight!.paraId)!;
    expect(para.text.slice(s.highlight!.charStart, s.highlight!.charEnd)).toBe(f.q1);
  });

  it('인용이 다른 파일이면 그 파일이 선택되고 그 파일의 문단만 온다 (P7), file 파라미터보다 cite 가 우선', async () => {
    const f = await seedFetched({ files: 'two' });
    const s = (await getSource(f.rceptNo, { cite: f.cites[1]!, file: MAIN }))!;
    expect(s.selectedFile).toBe(ATT);
    expect(s.paragraphs.map((p) => p.paraId)).toEqual(['p00000', 'p00001']);
    expect(s.paragraphs.every((p) => [A0, A1].includes(p.text))).toBe(true);
    const para = s.paragraphs.find((p) => p.paraId === 'p00001')!;
    expect(para.text.slice(s.highlight!.charStart, s.highlight!.charEnd)).toBe(f.qA);
    // 본문 파일의 문단은 오지 않는다
    expect(s.paragraphs.map((p) => p.text)).not.toContain(P1);
  });

  it('문단 텍스트는 가공 없이 그대로 돌려준다 (<script> 도 글자 그대로)', async () => {
    const f = await seedFetched({ files: 'two' });
    const s = (await getSource(f.rceptNo, { file: ATT }))!;
    expect(s.paragraphs[1]!.text).toBe(A1);
  });

  it('다른 공시의 인용 ID 는 무시한다: 하이라이트 없이 문서를 보여 주고 오류가 아니다 (M5-25)', async () => {
    const f = await seedFetched();
    // 다른 공시의 요약·인용
    const other = await seedAlert(db, clock, { corpCode: '00000002' });
    await seedDocument(db, other.rceptNo, 'fetched', [
      { fileName: 'o.xml', paragraphs: [{ text: '다른 공시 문단입니다 입니다' }] },
    ]);
    const o = await seedSummary(db, other.rceptNo, {
      status: 'ready',
      bullets: [
        {
          text: '다른',
          citations: [
            { fileName: 'o.xml', paraId: 'p00000', charStart: 0, charEnd: 5, quote: '다른 공시 ' },
          ],
        },
      ],
    });
    const s = (await getSource(f.rceptNo, { cite: o.citationIds[0]![0]! }))!;
    expect(s.highlight).toBeNull();
    expect(s.selectedFile).toBe(MAIN);
    expect(s.paragraphs).toHaveLength(3);
    expect(JSON.stringify(s)).not.toContain('다른 공시 문단');
  });

  it('없는 인용 ID·잘못된 값(0, 음수, NaN, 소수, 안전하지 않은 큰 수)은 무시한다', async () => {
    const f = await seedFetched();
    for (const cite of [
      999_999,
      0,
      -1,
      Number.NaN,
      1.5,
      Number.MAX_SAFE_INTEGER + 10,
      null,
      undefined,
    ]) {
      const s = (await getSource(f.rceptNo, { cite }))!;
      expect(s.highlight, String(cite)).toBeNull();
      expect(s.selectedFile).toBe(MAIN);
    }
  });

  // P2-M3-16 (PD-34): 하이라이트 대상 인용은 summary_bullet 과 qa_answer 두 종류다.
  // (P2-M3 이전에는 qa_answer 를 무시했으나 Q&A 답변 인용도 같은 뷰어로 연다 — 의도된 동작 변경)
  it('owner_type 이 qa_answer 인 인용도 하이라이트가 된다 (같은 rcept_no, 범위가 인용 구절과 정확히 같다)', async () => {
    const f = await seedFetched();
    const [row] = await db
      .insert(citation)
      .values({
        ownerType: 'qa_answer',
        ownerId: 1,
        rceptNo: f.rceptNo,
        fileName: MAIN,
        paraId: 'p00001',
        charStart: 0,
        charEnd: 5,
        quote: P1.slice(0, 5),
      })
      .returning({ id: citation.id });
    const s = (await getSource(f.rceptNo, { cite: row!.id }))!;
    expect(s.highlight).toMatchObject({
      fileName: MAIN,
      paraId: 'p00001',
      charStart: 0,
      charEnd: 5,
      citationId: row!.id,
    });
    const para = s.paragraphs.find((p) => p.paraId === s.highlight!.paraId)!;
    expect(para.text.slice(s.highlight!.charStart, s.highlight!.charEnd)).toBe(P1.slice(0, 5));
  });

  it('qa_answer 인용이 다른 파일을 가리키면 그 파일이 선택된다 (P7)', async () => {
    const f = await seedFetched({ files: 'two' });
    const [row] = await db
      .insert(citation)
      .values({
        ownerType: 'qa_answer',
        ownerId: 7,
        rceptNo: f.rceptNo,
        fileName: ATT,
        paraId: 'p00000',
        charStart: 0,
        charEnd: 5,
        quote: A0.slice(0, 5),
      })
      .returning({ id: citation.id });
    const s = (await getSource(f.rceptNo, { cite: row!.id }))!;
    expect(s.selectedFile).toBe(ATT);
    expect(s.highlight).toMatchObject({ fileName: ATT, paraId: 'p00000' });
  });

  it('다른 공시(rcept_no)의 qa_answer 인용 ID 는 무시한다: 하이라이트 없이 문서를 보여 주고 오류가 아니다', async () => {
    const f = await seedFetched();
    const other = await seedAlert(db, clock, { corpCode: '00000002' });
    await seedDocument(db, other.rceptNo, 'fetched', [
      { fileName: 'o.xml', paragraphs: [{ text: '다른 공시 문단입니다 입니다' }] },
    ]);
    const [row] = await db
      .insert(citation)
      .values({
        ownerType: 'qa_answer',
        ownerId: 3,
        rceptNo: other.rceptNo,
        fileName: 'o.xml',
        paraId: 'p00000',
        charStart: 0,
        charEnd: 5,
        quote: '다른 공시 ',
      })
      .returning({ id: citation.id });
    const s = (await getSource(f.rceptNo, { cite: row!.id }))!;
    expect(s.highlight).toBeNull();
    expect(s.selectedFile).toBe(MAIN);
    expect(s.paragraphs).toHaveLength(3);
    expect(JSON.stringify(s)).not.toContain('다른 공시 문단');
  });

  it('summary_bullet 인용은 그대로 하이라이트가 된다 (회귀: 필터 확장이 기존 동작을 바꾸지 않는다)', async () => {
    const f = await seedFetched();
    const s = (await getSource(f.rceptNo, { cite: f.cites[0]! }))!;
    expect(s.highlight).toMatchObject({ paraId: 'p00001', citationId: f.cites[0] });
  });

  it('범위가 문단 길이를 넘는 비정상 인용은 하이라이트하지 않되 해당 파일은 보여 준다', async () => {
    const f = await seedFetched();
    const [row] = await db
      .insert(citation)
      .values({
        ownerType: 'summary_bullet',
        ownerId: 1,
        rceptNo: f.rceptNo,
        fileName: MAIN,
        paraId: 'p00001',
        charStart: 5,
        charEnd: 9_999,
        quote: '범위 초과 인용',
      })
      .returning({ id: citation.id });
    const s = (await getSource(f.rceptNo, { cite: row!.id }))!;
    expect(s.highlight).toBeNull();
    expect(s.selectedFile).toBe(MAIN);
    expect(s.paragraphs).toHaveLength(3);
  });

  it('없는 문단을 가리키는 인용은 하이라이트하지 않는다', async () => {
    const f = await seedFetched();
    const [row] = await db
      .insert(citation)
      .values({
        ownerType: 'summary_bullet',
        ownerId: 1,
        rceptNo: f.rceptNo,
        fileName: MAIN,
        paraId: 'p99999',
        charStart: 0,
        charEnd: 5,
        quote: '없는 문단 인용',
      })
      .returning({ id: citation.id });
    expect((await getSource(f.rceptNo, { cite: row!.id }))!.highlight).toBeNull();
  });

  it('start == end 인 빈 범위는 하이라이트하지 않는다', async () => {
    const f = await seedFetched();
    const [row] = await db
      .insert(citation)
      .values({
        ownerType: 'summary_bullet',
        ownerId: 1,
        rceptNo: f.rceptNo,
        fileName: MAIN,
        paraId: 'p00001',
        charStart: 3,
        charEnd: 3,
        quote: '빈 범위 인용입니다',
      })
      .returning({ id: citation.id });
    expect((await getSource(f.rceptNo, { cite: row!.id }))!.highlight).toBeNull();
  });
});

describe('file 파라미터', () => {
  it('존재하는 파일이면 그 파일을, 없는 파일·허용 형식이 아닌 이름이면 첫 파일을 보여 준다', async () => {
    const f = await seedFetched({ files: 'two' });
    expect((await getSource(f.rceptNo, { file: ATT }))!.selectedFile).toBe(ATT);
    for (const file of [
      'nope.xml',
      '../etc/passwd',
      '..\\x',
      'a/b.xml',
      '',
      ' ',
      `${ATT}%00`,
      'x'.repeat(300),
      null,
      undefined,
    ]) {
      const s = (await getSource(f.rceptNo, { file }))!;
      expect(s.selectedFile, String(file)).toBe(MAIN);
    }
  });

  it('파일이 하나면 files 는 1개 (화면은 전환 UI 를 숨긴다)', async () => {
    const f = await seedFetched();
    expect((await getSource(f.rceptNo))!.files).toHaveLength(1);
  });
});

describe('웹은 DB 만 읽는다', () => {
  it('getSource 는 fetch 를 호출하지 않는다 (전역 fetch 가 호출되면 실패)', async () => {
    const f = await seedFetched();
    const orig = globalThis.fetch;
    let called = 0;
    globalThis.fetch = (() => {
      called += 1;
      return Promise.reject(new Error('외부 호출 금지'));
    }) as typeof fetch;
    try {
      await getSource(f.rceptNo, { cite: f.cites[0]! });
    } finally {
      globalThis.fetch = orig;
    }
    expect(called).toBe(0);
  });
});

// M6-16 (ADR-050): 긴 파일은 상한 안의 연속 구간만 읽고, 인용 문단은 항상 포함한다
describe('긴 파일 윈도우 (M6-16)', () => {
  /** 문단 n 개짜리 큰 파일을 SQL 로 만든다. 각 문단의 글자 수는 len (정수 상수) */
  async function seedBigFile(
    n: number,
    len: number,
    fileName = MAIN,
  ): Promise<{ rceptNo: string }> {
    const a = await seedAlert(db, clock, {
      corpCode: '00000001',
      reportNm: '주요사항보고서(유상증자결정)',
    });
    await db.execute(sql`
      INSERT INTO filing_document (rcept_no, status, created_at, updated_at, fetched_at, extractor_version)
      VALUES (${a.rceptNo}, 'fetched', now(), now(), now(), 1)
    `);
    await db.execute(sql`
      INSERT INTO document_file (rcept_no, file_name, seq, encoding, text_sha256, char_count)
      VALUES (${a.rceptNo}, ${fileName}, 0, 'utf-8', ${'a'.repeat(64)}, ${n * (len + 1)})
    `);
    // 문단 텍스트 길이 = len, 오프셋은 문단 사이 줄바꿈 1자를 포함해 누적 (char_end - char_start = len)
    await db.execute(sql`
      INSERT INTO document_paragraph (rcept_no, file_name, para_id, seq, kind, text, char_start, char_end)
      SELECT ${a.rceptNo}, ${fileName}, 'p' || lpad(g::text, 5, '0'), g, 'para',
             lpad(g::text, ${len}::int, 'x'),
             g * (${len}::int + 1), g * (${len}::int + 1) + ${len}::int
      FROM generate_series(0, ${n - 1}) g
    `);
    return a;
  }

  it('상수: 문단 1500개 · 250,000자 (ADR-050)', () => {
    expect(SOURCE_VIEWER_MAX_PARAGRAPHS).toBe(1500);
    expect(SOURCE_VIEWER_MAX_CHARS).toBe(250_000);
  });

  it('상한 이하 파일은 전체를 돌려주고 truncated=false, shown=total', async () => {
    const a = await seedFetched();
    const dto = (await getSource(a.rceptNo, {}, db))!;
    expect(dto.paragraphWindow).toEqual({ truncated: false, shown: 3, total: 3 });
  });

  it('상태가 fetched 가 아니면 paragraphWindow 는 {false, 0, 0}', async () => {
    const a = await seedAlert(db, clock, { corpCode: '00000001' });
    await seedDocument(db, a.rceptNo, 'not_found');
    expect((await getSource(a.rceptNo, {}, db))!.paragraphWindow).toEqual({
      truncated: false,
      shown: 0,
      total: 0,
    });
  });

  it('문단 수 상한: 인용 없이 열면 파일 처음부터 1500개만, truncated=true 와 전체 수', async () => {
    const a = await seedBigFile(4000, 40);
    const dto = (await getSource(a.rceptNo, {}, db))!;
    expect(dto.paragraphs).toHaveLength(SOURCE_VIEWER_MAX_PARAGRAPHS);
    expect(dto.paragraphs[0]!.paraId).toBe('p00000');
    expect(dto.paragraphs.at(-1)!.paraId).toBe('p01499');
    expect(dto.paragraphWindow).toEqual({ truncated: true, shown: 1500, total: 4000 });
    expect(dto.highlight).toBeNull();
    // 파일 목록의 문단 수는 전체 기준
    expect(dto.files[0]!.paragraphCount).toBe(4000);
  });

  it('인용 문단이 상한 밖(3000번째)이어도 윈도우에 포함되고 하이라이트가 유지된다', async () => {
    const a = await seedBigFile(4000, 40);
    const target = 'p03000';
    const text = (
      await db.execute(
        sql`SELECT text FROM document_paragraph WHERE rcept_no = ${a.rceptNo} AND para_id = ${target}`,
      )
    ).rows[0] as { text: string };
    const s = await seedSummary(db, a.rceptNo, {
      status: 'ready',
      provider: 'mock',
      bullets: [
        {
          text: '요약',
          citations: [
            {
              fileName: MAIN,
              paraId: target,
              charStart: 1,
              charEnd: 5,
              quote: text.text.slice(1, 5),
            },
          ],
        },
      ],
    });
    const dto = (await getSource(a.rceptNo, { cite: s.citationIds[0]![0]! }, db))!;
    const ids = dto.paragraphs.map((p) => p.paraId);
    expect(ids).toContain(target);
    expect(ids.length).toBeLessThanOrEqual(SOURCE_VIEWER_MAX_PARAGRAPHS);
    // 연속 구간 (seq 순서, 빠진 문단 없음)
    const nums = ids.map((x) => Number(x.slice(1)));
    expect(nums).toEqual(Array.from({ length: nums.length }, (_, k) => nums[0]! + k));
    expect(dto.paragraphWindow).toMatchObject({ truncated: true, total: 4000, shown: ids.length });
    expect(dto.highlight).toMatchObject({
      paraId: target,
      charStart: 1,
      charEnd: 5,
      fileName: MAIN,
    });
    // 인용 문단이 윈도우 중앙 부근 (앞뒤로 번갈아 넓힌다)
    expect(nums[0]!).toBeGreaterThan(3000 - 1500);
    expect(nums.at(-1)!).toBeLessThan(3000 + 1500);
  });

  it('인용이 파일의 마지막 문단이면 앞쪽으로만 넓혀 1500개를 채운다', async () => {
    const a = await seedBigFile(2000, 30);
    const s = await seedSummary(db, a.rceptNo, {
      status: 'ready',
      provider: 'mock',
      bullets: [
        {
          text: '요약',
          citations: [{ fileName: MAIN, paraId: 'p01999', charStart: 0, charEnd: 4, quote: 'q' }],
        },
      ],
    });
    const dto = (await getSource(a.rceptNo, { cite: s.citationIds[0]![0]! }, db))!;
    expect(dto.paragraphs).toHaveLength(1500);
    expect(dto.paragraphs.at(-1)!.paraId).toBe('p01999');
    expect(dto.paragraphs[0]!.paraId).toBe('p00500');
    expect(dto.highlight?.paraId).toBe('p01999');
  });

  it('글자 수 상한: 문단 1000자 × 400개(40만자) → 250,000자 이내로 자르고 문단 수는 1500 미만', async () => {
    const a = await seedBigFile(400, 1000);
    const dto = (await getSource(a.rceptNo, {}, db))!;
    const chars = dto.paragraphs.reduce((n, p) => n + p.text.length, 0);
    expect(chars).toBeLessThanOrEqual(SOURCE_VIEWER_MAX_CHARS);
    expect(dto.paragraphs.length).toBe(250);
    expect(dto.paragraphWindow).toEqual({ truncated: true, shown: 250, total: 400 });
  });

  it('범위를 넘는 인용(문단 길이 초과)은 하이라이트 없이 구간만 돌려준다', async () => {
    const a = await seedBigFile(3000, 20);
    const s = await seedSummary(db, a.rceptNo, {
      status: 'ready',
      provider: 'mock',
      bullets: [
        {
          text: '요약',
          citations: [{ fileName: MAIN, paraId: 'p02500', charStart: 0, charEnd: 999, quote: 'q' }],
        },
      ],
    });
    const dto = (await getSource(a.rceptNo, { cite: s.citationIds[0]![0]! }, db))!;
    expect(dto.paragraphs.map((p) => p.paraId)).toContain('p02500');
    expect(dto.highlight).toBeNull();
    expect(dto.paragraphWindow.truncated).toBe(true);
  });

  it('텍스트 컬럼은 윈도우 구간만 읽는다 (전체 4000행 텍스트 조회 없음): 쿼리는 길이 조회 + 구간 조회', async () => {
    const a = await seedBigFile(4000, 40);
    const spy = vi.spyOn(db, 'execute');
    await getSource(a.rceptNo, {}, db);
    const texts = spy.mock.calls.map((c) => JSON.stringify(c[0]));
    spy.mockRestore();
    const withText = texts.filter((t) => /SELECT para_id, kind, text/.test(t));
    expect(withText).toHaveLength(1);
    expect(withText[0]).toMatch(/seq BETWEEN/);
    const lengthQuery = texts.find((t) => /char_end - char_start/.test(t));
    expect(lengthQuery).toBeDefined();
    expect(lengthQuery).not.toMatch(/\btext\b/);
  });

  it('여러 파일: 선택한 파일 기준으로 윈도우가 계산된다 (다른 파일의 큰 문단 수에 영향받지 않음)', async () => {
    const a = await seedBigFile(3000, 30, MAIN);
    await db.execute(sql`
      INSERT INTO document_file (rcept_no, file_name, seq, encoding, text_sha256, char_count)
      VALUES (${a.rceptNo}, ${ATT}, 1, 'utf-8', ${'b'.repeat(64)}, 0)
    `);
    await db.execute(sql`
      INSERT INTO document_paragraph (rcept_no, file_name, para_id, seq, kind, text, char_start, char_end)
      VALUES (${a.rceptNo}, ${ATT}, 'p00000', 0, 'para', '첨부 한 문단', 0, 7)
    `);
    const dto = (await getSource(a.rceptNo, { file: ATT }, db))!;
    expect(dto.selectedFile).toBe(ATT);
    expect(dto.paragraphWindow).toEqual({ truncated: false, shown: 1, total: 1 });
  });
});

describe('getSourceTitle (코드 F1: generateMetadata 가 getSource 전체를 읽지 않는다)', () => {
  it('정규화된 보고서명만 돌려주고 쿼리는 1건, 원문 테이블을 읽지 않는다', async () => {
    const a = await seedFetched();
    const spy = vi.spyOn(db, 'execute');
    const title = await getSourceTitle(a.rceptNo, db);
    const calls = spy.mock.calls.map((c) => JSON.stringify(c[0]));
    spy.mockRestore();
    expect(title).toEqual({ reportNm: '주요사항보고서(유상증자결정)' });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/report_nm/);
    expect(calls[0]).not.toMatch(/document_paragraph|document_file|filing_document/);
  });

  it('정정 접두를 정규화 표시명으로 유지한다 (getSource 의 reportNm 과 같다)', async () => {
    const a = await seedAlert(db, clock, {
      corpCode: '00000001',
      reportNm: '[기재정정]주요사항보고서(회사합병결정)',
    });
    const full = (await getSource(a.rceptNo, {}, db))!;
    expect(await getSourceTitle(a.rceptNo, db)).toEqual({ reportNm: full.reportNm });
  });

  it('14자리 숫자가 아니거나 공시가 없으면 null', async () => {
    expect(await getSourceTitle('abc', db)).toBeNull();
    expect(await getSourceTitle("2026'; DROP TABLE filing;--", db)).toBeNull();
    expect(await getSourceTitle('20260399999999', db)).toBeNull();
  });
});
