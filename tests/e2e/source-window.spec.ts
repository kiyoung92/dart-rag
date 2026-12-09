// M6 원문 뷰어 윈도우 E2E (ADR-050, M6-16, T6): 문단이 많은 긴 파일에서도 한 번에 일부 구간만 보여 준다.
// - 인용 문단이 상한 밖(2500번째)이어도 그 문단을 포함한 구간을 보여 주고 하이라이트(mark)는 정확히 1개, 포커스가 간다.
// - 잘렸다는 안내와 DART 원문 링크가 보인다. 인용이 없으면 앞부분을 보여 준다.
// - 응답 크기(HTML + RSC 페이로드)를 측정해 2.5 MiB 이하임을 확인한다 (보통 파일과 최악 파일).
import { expect, test } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { createTestDb } from '../support/db';
import { resetAlertData } from './support/alerts-data';
import { expectNoHorizontalScroll, expectNoSeriousAxe } from './support/audit';
import { rno } from './support/feed-data';
import { resetStatusData } from './support/status-data';
import { addSummaryFiling, seedDocument, seedSummary } from './support/summary-data';

const { db, close } = createTestDb({ max: 2 });
test.afterAll(async () => {
  await resetStatusData(db);
  await resetAlertData(db);
  await close();
});
test.beforeEach(async () => resetStatusData(db));

const FILE = '20260210000001.xml';
const MAX_BYTES = 2.5 * 1024 * 1024;
const DART = 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=';

/** 문단 n 개(각 len 글자)로 파일을 채우고 `target` 번째 문단 끝 4글자(번호)를 인용하는 요약을 만든다 */
async function seedLongFile(n: number, len: number, target: number) {
  const rceptNo = rno('2026-02-10', 1);
  await addSummaryFiling(db, rceptNo);
  await seedDocument(db, rceptNo, 'fetched', [
    { fileName: FILE, paragraphs: [{ text: '자리표시' }] },
  ]);
  await db.execute(sql`DELETE FROM document_paragraph WHERE rcept_no = ${rceptNo}`);
  await db.execute(sql`
    INSERT INTO document_paragraph (rcept_no, file_name, para_id, seq, kind, text, char_start, char_end)
    SELECT ${rceptNo}, ${FILE}, 'p' || lpad(g::text, 5, '0'), g, 'para',
           lpad(g::text, ${len}::int, '가'),
           g * (${len}::int + 1), g * (${len}::int + 1) + ${len}::int
    FROM generate_series(0, ${n - 1}) g
  `);
  const quote = String(target).padStart(len, '가').slice(-4); // 문단 끝 4글자 (번호)
  const s = await seedSummary(db, rceptNo, {
    status: 'ready',
    provider: 'ollama',
    modelUsed: 'qwen3:8b',
    promptVersion: 'filing-summary@1',
    bullets: [
      {
        text: '먼 문단을 인용하는 요약',
        citations: [
          {
            fileName: FILE,
            paraId: `p${String(target).padStart(5, '0')}`,
            charStart: len - 4,
            charEnd: len,
            quote,
          },
        ],
      },
    ],
  });
  return { rceptNo, citationId: s.citationIds[0]![0]!, quote };
}

test('인용 문단이 상한 밖이어도 그 구간을 보여 준다: mark 1개·포커스·안내·DART 링크, 응답 ≤ 2.5 MiB', async ({
  page,
}, testInfo) => {
  // 3000 문단 × 45자 = 135,000자 (문단 상한 1500 에 걸린다), 인용은 2500번째
  const { rceptNo, citationId, quote } = await seedLongFile(3000, 45, 2500);
  const url = `/filings/${rceptNo}/source?cite=${citationId}`;
  const res = await page.request.get(url);
  expect(res.status()).toBe(200);
  const bytes = (await res.body()).length;
  testInfo.annotations.push({ type: '응답 바이트(135k자, 3000문단)', description: String(bytes) });
  expect(bytes, '응답 크기').toBeLessThanOrEqual(MAX_BYTES);

  await page.goto(url);
  const notice = page.getByTestId('source-truncated-notice');
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('전체 3,000개 문단 중');
  const shown = Number(
    /중\s*([\d,]+)개 문단을 표시/
      .exec((await notice.textContent()) ?? '')?.[1]
      ?.replaceAll(',', ''),
  );
  expect(shown).toBeGreaterThan(0);
  expect(shown).toBeLessThanOrEqual(1500);
  await expect(notice.getByRole('link', { name: /DART 원문에서 전체 보기/ })).toHaveAttribute(
    'href',
    `${DART}${rceptNo}`,
  );
  // 인용 하이라이트는 정확히 1개, 인용한 글자 그대로, 포커스가 간다
  await expect(page.getByTestId('source-highlight')).toHaveCount(1);
  await expect(page.getByTestId('source-highlight')).toHaveText(quote);
  await expect(page.getByTestId('source-highlight')).toBeFocused();
  // 표시한 문단 수는 안내문의 shown 과 같다
  const paras = await page
    .locator(
      '[data-testid="source-paragraphs"] > div, [data-testid="source-paragraphs"] > p, [data-testid="source-paragraphs"] > h3',
    )
    .count();
  expect(paras).toBe(shown);
  await expectNoSeriousAxe(page, '[긴 원문 뷰어]');
  await expectNoHorizontalScroll(page, '[긴 원문 뷰어]');
});

test('인용이 없으면 앞부분을 보여 주고 하이라이트가 없다', async ({ page }) => {
  const { rceptNo } = await seedLongFile(3000, 45, 2500);
  await page.goto(`/filings/${rceptNo}/source`);
  await expect(page.getByTestId('source-truncated-notice')).toBeVisible();
  await expect(page.getByTestId('source-highlight')).toHaveCount(0);
  await expect(page.getByTestId('source-paragraphs')).toContainText('0001');
  await expect(page.getByTestId('source-paragraphs')).not.toContainText('2500');
});

test('상한 이하의 짧은 파일은 안내 없이 전체를 보여 준다', async ({ page }) => {
  const { rceptNo, citationId } = await seedLongFile(50, 40, 20);
  await page.goto(`/filings/${rceptNo}/source?cite=${citationId}`);
  await expect(page.getByTestId('source-truncated-notice')).toHaveCount(0);
  await expect(page.getByTestId('source-highlight')).toHaveCount(1);
});

test('최악 파일(문단 길이로 글자 상한 250,000자에 걸림): 응답 ≤ 2.5 MiB', async ({
  page,
}, testInfo) => {
  // 1000 문단 × 400자 = 400,000자 → 글자 상한(250,000)에 걸려 일부만 보인다. 인용은 800번째
  const { rceptNo, citationId, quote } = await seedLongFile(1000, 400, 800);
  const url = `/filings/${rceptNo}/source?cite=${citationId}`;
  const res = await page.request.get(url);
  expect(res.status()).toBe(200);
  const bytes = (await res.body()).length;
  testInfo.annotations.push({ type: '응답 바이트(최악, 400k자)', description: String(bytes) });
  expect(bytes, '응답 크기').toBeLessThanOrEqual(MAX_BYTES);
  await page.goto(url);
  await expect(page.getByTestId('source-truncated-notice')).toBeVisible();
  await expect(page.getByTestId('source-highlight')).toHaveCount(1);
  await expect(page.getByTestId('source-highlight')).toHaveText(quote);
  await expectNoHorizontalScroll(page, '[최악 원문 뷰어]');
});
