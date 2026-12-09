// M5 E2E: 공시 상세의 AI 요약 섹션과 원문 뷰어 (M5-21..M5-28).
// 데이터는 테스트 DB 에 직접 시드한다 (실제 OpenDART·LLM 호출 없음, 웹 서버는 LLM_PROVIDER=none).
// 1280 / 375 프로젝트에서 모두 실행된다.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { createTestDb } from '../support/db';
import { resetAlertData } from './support/alerts-data';
import { rno } from './support/feed-data';
import {
  addSummaryFiling,
  resetSummaryData,
  seedDocument,
  seedSummary,
} from './support/summary-data';
import { loginViaUi } from './support/ui';

const { db, close } = createTestDb({ max: 2 });

test.afterAll(async () => {
  await resetSummaryData(db);
  await resetAlertData(db);
  await close();
});
test.beforeEach(async () => resetSummaryData(db));

const VIEWER = 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=';
const MAIN = '20260210000001.xml';
const ATT = '20260210000001_00760.xml';
const XSS = '<script>window.__xss=1</script><img src=x onerror=window.__xss=2>';
const LONG_ROW = `긴표행 | ${'가나다라마바사아자차'.repeat(20)} | ${'A1B2C3D4E5'.repeat(20)}`; // 공백 없는 긴 열
const ids = {
  ready: rno('2026-02-10', 1),
  other: rno('2026-02-10', 2),
};
const GENERATED = new Date('2026-02-10T05:30:00.000Z'); // 14:30 KST

const detail = (page: Page) => page.getByTestId('filing-detail');
const section = (page: Page) => page.getByTestId('summary-section');

/** 페이지 수준 가로 스크롤이 없는지 */
async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, '가로 스크롤 폭').toBeLessThanOrEqual(0);
}

/** CSP 위반 콘솔 메시지와 페이지 오류를 모은다 */
function watchConsole(page: Page) {
  const problems: string[] = [];
  page.on('console', (m) => {
    const t = m.text();
    if (/content security policy|refused to (apply|execute|load)/i.test(t)) problems.push(t);
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  return problems;
}

/** 본문(문단 3개) + 첨부(문단 2개) 두 파일의 ready 요약. 인용 ID 를 돌려준다 */
async function seedReadyFiling(
  o: { truncated?: boolean; partial?: boolean; bullets?: number; text?: string } = {},
) {
  const rceptNo = ids.ready;
  await addSummaryFiling(db, rceptNo);
  const p1 = '보통주식 1,000,000주를 발행하며 발행가액은 5,000원입니다.';
  const quote = '1,000,000주를 발행';
  const i1 = p1.indexOf(quote);
  const attQuote = '첨부 인용 구절';
  const attPara = `첨부 문서 둘째 문단: ${attQuote} 입니다. ${XSS}`;
  await seedDocument(db, rceptNo, 'fetched', [
    {
      fileName: MAIN,
      paragraphs: [
        { kind: 'heading', text: '유상증자 결정' },
        { kind: 'para', text: p1 },
        { kind: 'table_row', text: LONG_ROW },
        ...Array.from({ length: 40 }, (_, k) => ({
          kind: 'para' as const,
          text: `채움 문단 ${k} — 뷰어를 아래로 스크롤하게 만드는 긴 문장입니다. `.repeat(3),
        })),
      ],
    },
    { fileName: ATT, paragraphs: [{ text: '첨부 문서 첫 문단' }, { text: attPara }] },
  ]);
  const n = o.bullets ?? 2;
  const bullets = Array.from({ length: n }, (_, k) => ({
    text: k === 0 ? (o.text ?? '유상증자로 보통주 100만 주를 발행합니다.') : `요약 항목 ${k + 1}`,
    citations:
      k === 0
        ? [
            { fileName: MAIN, paraId: 'p00001', charStart: i1, charEnd: i1 + quote.length, quote },
            {
              fileName: ATT,
              paraId: 'p00001',
              charStart: attPara.indexOf(attQuote),
              charEnd: attPara.indexOf(attQuote) + attQuote.length,
              quote: attQuote,
            },
          ]
        : [{ fileName: MAIN, paraId: 'p00000', charStart: 0, charEnd: 6, quote: '유상증자 결' }],
  }));
  const s = await seedSummary(db, rceptNo, {
    status: 'ready',
    provider: 'ollama',
    modelUsed: 'qwen3:8b',
    promptVersion: 'filing-summary@1',
    truncated: o.truncated ?? false,
    completedAt: GENERATED,
    outputRaw: {
      v: 1,
      text: 'RAW_NEVER_SHOWN',
      validation: { droppedCitations: o.partial ? 1 : 0, droppedBullets: 0, failure: null },
    },
    bullets,
  });
  return { rceptNo, citationIds: s.citationIds.flat(), quote, attQuote };
}

test.describe('상세의 요약 섹션 (M5-21, M5-23)', () => {
  test('ready: AI 라벨·글머리표·인용 링크·제공자/모델·생성 시각(KST)·출처가 보인다 (방문자)', async ({
    page,
  }) => {
    const s = await seedReadyFiling();
    await page.goto(`/filings/${s.rceptNo}`);
    const sec = section(page);
    await expect(sec).toBeVisible();
    await expect(sec.getByRole('heading', { name: 'AI 요약' })).toBeVisible();
    await expect(page.getByTestId('summary-status')).toHaveText('요약 완료');
    await expect(page.getByTestId('summary-ai-label')).toHaveText(
      'AI 생성 요약 — 원문을 확인하세요',
    );
    await expect(sec.getByTestId('summary-bullet')).toHaveCount(2);
    await expect(sec.getByTestId('summary-bullet').first()).toContainText(
      '유상증자로 보통주 100만 주를 발행합니다.',
    );
    await expect(sec.getByRole('link', { name: '인용 1 원문 보기' })).toBeVisible();
    await expect(sec.getByRole('link', { name: '인용 2 원문 보기' })).toBeVisible();
    await expect(sec.getByRole('link', { name: '인용 3 원문 보기' })).toBeVisible();
    await expect(sec.getByText(s.quote)).toBeVisible();
    const meta = page.getByTestId('summary-meta');
    await expect(meta).toContainText('모델 qwen3:8b');
    await expect(meta).toContainText('2026-02-10');
    await expect(meta).toContainText('14:30');
    await expect(meta).toContainText('(KST)');
    await expect(sec.getByText('출처: 금융감독원 DART')).toBeVisible();
    // 안내 문구는 켜지지 않았다
    await expect(page.getByTestId('summary-partial-notice')).toHaveCount(0);
    await expect(page.getByTestId('summary-truncated-notice')).toHaveCount(0);
    // output_raw 의 원시 텍스트는 HTML 에도 없다
    const html = await (await page.request.get(`/filings/${s.rceptNo}`)).text();
    expect(html).not.toContain('RAW_NEVER_SHOWN');
  });

  test('truncated / partial 이면 각 안내 문구가 보인다 (P5, P8)', async ({ page }) => {
    const s = await seedReadyFiling({ truncated: true, partial: true });
    await page.goto(`/filings/${s.rceptNo}`);
    await expect(page.getByTestId('summary-truncated-notice')).toHaveText(
      '원문이 길어 앞부분만 요약에 사용했습니다',
    );
    await expect(page.getByTestId('summary-partial-notice')).toHaveText(
      '일부 항목은 인용 검증에 실패해 제외되었습니다',
    );
  });

  test('요약 행이 없으면 요약 섹션이 없다 (P3)', async ({ page }) => {
    await addSummaryFiling(db, ids.other);
    await page.goto(`/filings/${ids.other}`);
    await expect(detail(page)).toBeVisible();
    await expect(section(page)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'AI 요약' })).toHaveCount(0);
    await expect(page.getByText('AI 생성 요약')).toHaveCount(0);
  });

  const STATUS_CASES = [
    ['queued', '요약 생성 중'],
    ['waiting_source', '요약 생성 중'],
    ['generating', '요약 생성 중'],
    ['no_source', '원문 없음'],
    ['cap_exceeded', '요약 한도 초과'],
    ['failed', '요약 실패'],
    ['disabled', '요약 비활성'],
  ] as const;
  for (const [status, label] of STATUS_CASES) {
    test(`상태 ${status}: 텍스트 배지 "${label}" 만 보이고 글머리표·AI 라벨은 없다`, async ({
      page,
    }) => {
      await addSummaryFiling(db, ids.other);
      await seedSummary(db, ids.other, {
        status,
        errorClass: status === 'failed' ? 'timeout' : null,
        bullets: [{ text: '남아 있어도 보이면 안 되는 글머리표', citations: [] }],
      });
      await page.goto(`/filings/${ids.other}`);
      await expect(page.getByTestId('summary-status')).toHaveText(label);
      await expect(section(page)).toHaveAttribute('data-summary-status', status);
      await expect(page.getByTestId('summary-bullet')).toHaveCount(0);
      await expect(page.getByTestId('summary-ai-label')).toHaveCount(0);
      await expect(section(page)).not.toContainText('남아 있어도 보이면 안 되는');
      await expect(section(page)).not.toContainText('timeout'); // error_class 는 화면에 없다
    });
  }

  test('validation_failed: 상태 문구와 DART 원문 링크(새 탭, noopener)', async ({ page }) => {
    await addSummaryFiling(db, ids.other);
    await seedSummary(db, ids.other, { status: 'validation_failed' });
    await page.goto(`/filings/${ids.other}`);
    await expect(page.getByTestId('summary-status')).toHaveText('요약 검증 실패 — 원문 확인');
    const link = section(page).getByRole('link', { name: /DART 원문 보기/ });
    await expect(link).toHaveAttribute('href', `${VIEWER}${ids.other}`);
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  test('M5-23: 요약 생성 중 → 최종 상태가 되면 새로고침 시 새 상태가 보인다', async ({ page }) => {
    const s = await seedReadyFiling();
    // 처음에는 생성 중인 상태로 되돌려 놓는다
    await db.execute(
      sql`UPDATE filing_summary SET status = 'generating', completed_at = NULL WHERE rcept_no = ${s.rceptNo}`,
    );
    await page.goto(`/filings/${s.rceptNo}`);
    await expect(page.getByTestId('summary-status')).toHaveText('요약 생성 중');
    await expect(page.getByTestId('summary-bullet')).toHaveCount(0);
    await db.execute(
      sql`UPDATE filing_summary SET status = 'ready', completed_at = ${GENERATED} WHERE rcept_no = ${s.rceptNo}`,
    );
    await page.reload();
    await expect(page.getByTestId('summary-status')).toHaveText('요약 완료');
    await expect(page.getByTestId('summary-bullet')).toHaveCount(2);
  });

  test('관리자도 같은 요약을 본다 (P9) — 로그인 후에도 내용 동일', async ({ page }) => {
    const s = await seedReadyFiling();
    await page.goto(`/filings/${s.rceptNo}`);
    const visitorText = await section(page).innerText();
    await loginViaUi(page);
    await page.goto(`/filings/${s.rceptNo}`);
    await expect(section(page)).toBeVisible();
    expect(await section(page).innerText()).toBe(visitorText);
  });

  test('알림함 항목에 요약 상태 문구가 있고 요약 행이 없는 항목에는 없다 (M5-22)', async ({
    page,
  }) => {
    await seedReadyFiling();
    await addSummaryFiling(db, ids.other);
    await page.goto('/');
    const withSummary = page.locator(`[data-testid="alert-item"][data-rcept-no="${ids.ready}"]`);
    const without = page.locator(`[data-testid="alert-item"][data-rcept-no="${ids.other}"]`);
    await expect(withSummary.getByTestId('alert-summary-status')).toHaveText('요약 완료');
    await expect(without.getByTestId('alert-summary-status')).toHaveCount(0);
    // 요약 본문은 알림함에 나오지 않는다 (P6)
    await expect(page.getByText('유상증자로 보통주 100만 주를 발행합니다.')).toHaveCount(0);
  });

  test('접근성 검사(axe)와 가로 스크롤 없음 — 5개 글머리표 상세', async ({ page }) => {
    const s = await seedReadyFiling({ bullets: 5, truncated: true, partial: true });
    await page.goto(`/filings/${s.rceptNo}`);
    await expect(section(page).getByTestId('summary-bullet')).toHaveCount(5);
    await expectNoHorizontalScroll(page);
    const res = await new AxeBuilder({ page }).analyze();
    expect(res.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });

  test('M5-26: 글머리표의 HTML/스크립트는 글자 그대로 보이고 실행되지 않는다, CSP 위반 0', async ({
    page,
  }) => {
    const problems = watchConsole(page);
    const s = await seedReadyFiling({ text: XSS });
    await page.goto(`/filings/${s.rceptNo}`);
    await expect(section(page).getByTestId('summary-bullet').first()).toContainText(XSS);
    expect(
      await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
    ).toBeUndefined();
    await expect(section(page).locator('script, img')).toHaveCount(0);
    expect(problems).toEqual([]);
  });
});

test.describe('원문 뷰어 (M5-24, M5-25, M5-26, M5-27)', () => {
  test('인용 링크를 클릭하면 뷰어가 열리고 인용 구절만 mark 로 표시, 화면 안으로 스크롤, 포커스 이동', async ({
    page,
  }) => {
    const problems = watchConsole(page);
    const s = await seedReadyFiling();
    await page.goto(`/filings/${s.rceptNo}`);
    await page.getByRole('link', { name: '인용 1 원문 보기' }).click();
    await expect(page).toHaveURL(
      new RegExp(`/filings/${s.rceptNo}/source\\?cite=${s.citationIds[0]}$`),
    );
    const viewer = page.getByTestId('source-viewer');
    await expect(viewer).toBeVisible();
    const mark = page.getByTestId('source-highlight');
    await expect(mark).toHaveCount(1);
    await expect(mark).toHaveText(s.quote);
    await expect(mark).toBeInViewport();
    await expect(mark).toBeFocused();
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('quote');
    // mark 는 인용된 문단 안에만 있다
    const parent = await mark.evaluate((el) => el.parentElement?.getAttribute('data-para-id'));
    expect(parent).toBe('p00001');
    // 머리말·링크
    await expect(page.getByRole('link', { name: '공시 상세로' })).toHaveAttribute(
      'href',
      `/filings/${s.rceptNo}`,
    );
    const dart = page.getByRole('link', { name: /^DART 원문 보기/ });
    await expect(dart).toHaveAttribute('href', `${VIEWER}${s.rceptNo}`);
    await expect(dart).toHaveAttribute('target', '_blank');
    await expect(page.getByText('출처: 금융감독원 DART')).toBeVisible();
    expect(problems).toEqual([]);
  });

  test('키보드: Tab 으로 인용 링크에 도달해 Enter 로 열 수 있다', async ({ page }) => {
    const s = await seedReadyFiling();
    await page.goto(`/filings/${s.rceptNo}`);
    const link = page.getByRole('link', { name: '인용 1 원문 보기' });
    await link.focus();
    await expect(link).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/source\?cite=\d+$/);
    await expect(page.getByTestId('source-highlight')).toBeFocused();
  });

  test('다른 파일의 인용: 그 파일이 선택되고 파일 전환 링크는 aria-current 로 현재 파일을 표시한다', async ({
    page,
  }) => {
    const s = await seedReadyFiling();
    await page.goto(`/filings/${s.rceptNo}/source?cite=${s.citationIds[1]}`);
    const switcher = page.getByTestId('source-file-switcher');
    await expect(switcher).toBeVisible();
    await expect(switcher.getByRole('link', { name: new RegExp(`^${ATT}`) })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(switcher.getByRole('link', { name: new RegExp(`^${MAIN}`) })).not.toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.getByTestId('source-highlight')).toHaveText(s.attQuote);
    // 본문 파일 문단은 보이지 않는다
    await expect(page.getByText('유상증자 결정', { exact: true })).toHaveCount(0);
  });

  test('파일 전환: 링크로 다른 파일의 문단 전체를 보고, 하이라이트는 없다', async ({ page }) => {
    const s = await seedReadyFiling();
    await page.goto(`/filings/${s.rceptNo}/source`);
    const switcher = page.getByTestId('source-file-switcher');
    await expect(page.getByTestId('source-highlight')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: '유상증자 결정', level: 3 })).toBeVisible();
    await switcher.getByRole('link', { name: new RegExp(`^${ATT}`) }).click();
    await expect(page).toHaveURL(new RegExp(`source\\?file=${ATT.replace('.', '\\.')}$`));
    await expect(page.getByText('첨부 문서 첫 문단')).toBeVisible();
    await expect(page.getByText('첨부 문서 둘째 문단', { exact: false })).toBeVisible();
    await expect(page.getByTestId('source-highlight')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: '유상증자 결정', level: 3 })).toHaveCount(0);
  });

  test('인용 없이 열면 첫 파일을 처음부터 보여 주고 문단 종류별 마크업이다', async ({ page }) => {
    const s = await seedReadyFiling();
    await page.goto(`/filings/${s.rceptNo}/source`);
    const paras = page.getByTestId('source-paragraphs');
    await expect(paras.locator('[data-para-id="p00000"]')).toHaveJSProperty('tagName', 'H3');
    await expect(paras.locator('[data-para-id="p00001"]')).toHaveJSProperty('tagName', 'P');
    await expect(paras.locator('[data-para-id="p00002"]')).toHaveJSProperty('tagName', 'P');
    await expect(paras.locator('[data-para-id]')).toHaveCount(43);
  });

  test('M5-25: 다른 공시의 인용 ID·잘못된 cite/file 은 하이라이트 없이 문서를 보여 주고 오류가 아니다', async ({
    page,
  }) => {
    const s = await seedReadyFiling();
    await addSummaryFiling(db, ids.other);
    await seedDocument(db, ids.other, 'fetched', [
      { fileName: 'other.xml', paragraphs: [{ text: '다른 공시 문단 본문입니다' }] },
    ]);
    const o = await seedSummary(db, ids.other, {
      status: 'ready',
      bullets: [
        {
          text: '다른',
          citations: [
            {
              fileName: 'other.xml',
              paraId: 'p00000',
              charStart: 0,
              charEnd: 5,
              quote: '다른 공시 ',
            },
          ],
        },
      ],
    });
    const bad = [
      `cite=${o.citationIds[0]![0]}`, // 다른 공시의 인용
      'cite=999999',
      'cite=abc',
      'cite=-1',
      'cite=0',
      'cite=1.5',
      `cite=${'9'.repeat(30)}`,
      'file=nope.xml',
      'file=..%2F..%2Fetc%2Fpasswd',
      `file=${'x'.repeat(300)}`,
      'cite=1&cite=2',
    ];
    for (const qs of bad) {
      const res = await page.goto(`/filings/${s.rceptNo}/source?${qs}`);
      expect(res!.status(), qs).toBe(200);
      await expect(page.getByTestId('source-viewer'), qs).toBeVisible();
      await expect(page.getByTestId('source-highlight'), qs).toHaveCount(0);
      await expect(
        page.getByRole('heading', { name: '유상증자 결정', level: 3 }),
        qs,
      ).toBeVisible();
      await expect(page.getByText('다른 공시 문단'), qs).toHaveCount(0);
    }
  });

  test('접수번호 형식이 틀리거나 없는 공시는 404', async ({ page }) => {
    for (const no of ['1234', 'abcdefghijklmn', '202602100000011', '20269999999999']) {
      const res = await page.goto(`/filings/${no}/source`);
      expect(res!.status(), no).toBe(404);
      await expect(page.getByTestId('source-viewer')).toHaveCount(0);
    }
  });

  const NOT_FETCHED = [
    ['pending', '원문 수집 대기 중'],
    ['deferred_cap', '원문 수집 대기 중 (일일 호출 한도)'],
    ['not_found', '원문 없음'],
    ['extract_failed', '원문을 읽을 수 없음'],
  ] as const;
  for (const [status, text] of NOT_FETCHED) {
    test(`원문 ${status}: 상태 문구와 DART 링크만, 문단 없음`, async ({ page }) => {
      await addSummaryFiling(db, ids.other);
      await seedDocument(db, ids.other, status);
      await page.goto(`/filings/${ids.other}/source`);
      await expect(page.getByTestId('source-status')).toContainText(text);
      await expect(page.getByTestId('source-status')).toHaveAttribute('data-source-status', status);
      await expect(page.getByTestId('source-paragraphs')).toHaveCount(0);
      await expect(page.getByTestId('source-highlight')).toHaveCount(0);
      await expect(page.getByRole('link', { name: /DART에서 원문 확인하기/ })).toHaveAttribute(
        'href',
        `${VIEWER}${ids.other}`,
      );
    });
  }

  test('원문 행이 없으면 "원문이 아직 수집되지 않았습니다" + DART 링크', async ({ page }) => {
    await addSummaryFiling(db, ids.other);
    await page.goto(`/filings/${ids.other}/source`);
    await expect(page.getByTestId('source-status')).toContainText(
      '원문이 아직 수집되지 않았습니다',
    );
    await expect(page.getByTestId('source-status')).toHaveAttribute('data-source-status', 'none');
    await expect(page.getByRole('link', { name: /DART에서 원문 확인하기/ })).toBeVisible();
  });

  test('M5-26: 문단의 스크립트/HTML 은 글자 그대로 보이고 실행되지 않는다, CSP 위반 0', async ({
    page,
  }) => {
    const problems = watchConsole(page);
    const s = await seedReadyFiling();
    await page.goto(`/filings/${s.rceptNo}/source?cite=${s.citationIds[1]}`);
    await expect(page.getByTestId('source-paragraphs')).toContainText(XSS);
    expect(
      await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
    ).toBeUndefined();
    await expect(page.getByTestId('source-paragraphs').locator('script, img')).toHaveCount(0);
    expect(problems).toEqual([]);
  });

  test('M5-27: 200자 이상 공백 없는 표 행이 있어도 가로 스크롤이 없다 (1280/375)', async ({
    page,
  }) => {
    const s = await seedReadyFiling();
    await page.goto(`/filings/${s.rceptNo}/source`);
    await expect(page.getByTestId('source-viewer')).toBeVisible();
    await expect(page.getByTestId('source-paragraphs').getByText(/^긴표행/)).toBeVisible();
    await expectNoHorizontalScroll(page);
    // 인용으로 열어도 마찬가지
    await page.goto(`/filings/${s.rceptNo}/source?cite=${s.citationIds[0]}`);
    await expect(page.getByTestId('source-highlight')).toBeVisible();
    await expectNoHorizontalScroll(page);
  });

  test('M5-27: 접근성 검사(axe) — 하이라이트가 있는 뷰어', async ({ page }) => {
    const s = await seedReadyFiling();
    await page.goto(`/filings/${s.rceptNo}/source?cite=${s.citationIds[0]}`);
    await expect(page.getByTestId('source-highlight')).toBeVisible();
    const res = await new AxeBuilder({ page }).analyze();
    expect(res.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });

  test('관리자도 같은 뷰어를 본다 (P9) — 읽음 상태 UI 가 없다', async ({ page }) => {
    const s = await seedReadyFiling();
    await page.goto(`/filings/${s.rceptNo}/source?cite=${s.citationIds[0]}`);
    const visitorText = await page.getByTestId('source-paragraphs').innerText();
    await loginViaUi(page);
    await page.goto(`/filings/${s.rceptNo}/source?cite=${s.citationIds[0]}`);
    await expect(page.getByTestId('source-highlight')).toHaveText(s.quote);
    expect(await page.getByTestId('source-paragraphs').innerText()).toBe(visitorText);
  });
});

test.describe('M5-28: 화면 렌더링은 외부 호출이 없다', () => {
  test('상세와 뷰어는 같은 출처 요청만 보낸다 (제3자·DART·LLM 도메인 요청 0)', async ({ page }) => {
    const s = await seedReadyFiling();
    const foreign: string[] = [];
    page.on('request', (r) => {
      const u = new URL(r.url());
      if (!['localhost', '127.0.0.1'].includes(u.hostname)) foreign.push(r.url());
    });
    await page.goto(`/filings/${s.rceptNo}`);
    await expect(section(page)).toBeVisible();
    await page.goto(`/filings/${s.rceptNo}/source?cite=${s.citationIds[0]}`);
    await expect(page.getByTestId('source-highlight')).toBeVisible();
    expect(foreign).toEqual([]);
  });
});
