// 전 화면 교차 점검(M6, T2)용 공용 헬퍼: axe, 가로 스크롤, 키보드 탭 순서, 포커스 표시, 관리자 로그인.
// 화면별 스펙은 자기만의 추가 점검을 그대로 두고, 교차 스펙(a11y / responsive / auth-mutations / key-leak / xss)이 이 헬퍼로 모든 화면을 훑는다.
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';
import { E2E_ADMIN_PASSWORD, E2E_ADMIN_USERNAME } from './env';

/** 관리자 세션 쿠키를 브라우저 컨텍스트에 심는다 (UI 로그인 없이 API 로 로그인) */
export async function loginAsAdminApi(page: Page): Promise<void> {
  const res = await page.context().request.post('/api/auth/login', {
    data: { username: E2E_ADMIN_USERNAME, password: E2E_ADMIN_PASSWORD },
    headers: { 'X-Requested-With': 'fetch' },
  });
  expect(res.status(), '관리자 로그인').toBe(204);
}

/** 컨텍스트의 쿠키를 지워 방문자 상태로 만든다 */
export async function becomeVisitor(page: Page): Promise<void> {
  await page.context().clearCookies();
}

/** axe 심각(serious)·치명(critical) 위반이 없어야 한다. 위반이 있으면 규칙 id 와 대상 선택자를 보여 준다 */
export async function expectNoSeriousAxe(page: Page, label = ''): Promise<void> {
  const results = await new AxeBuilder({ page }).analyze();
  const serious = results.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical',
  );
  // soft: 한 화면의 위반이 다른 화면의 점검을 가리지 않도록 모두 모은 뒤 테스트를 실패시킨다
  expect
    .soft(
      serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
      `axe 심각·치명 위반 ${label}`,
    )
    .toEqual([]);
}

/** 페이지 수준 가로 스크롤이 없어야 한다 */
export async function expectNoHorizontalScroll(page: Page, label = ''): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `가로 스크롤 폭 ${label}`).toBeLessThanOrEqual(0);
}

/** 눈에 보이고 키보드로 포커스할 수 있는 요소를 DOM 순서대로 (id 또는 경로 문자열로) 나열한다 */
export async function domOrderFocusables(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const sel =
      'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), summary';
    const visible = (el: Element) => {
      const r = (el as HTMLElement).getBoundingClientRect();
      const cs = getComputedStyle(el);
      // checkVisibility 는 닫힌 <details> 안(content-visibility: hidden)이나 display:none 조상을 걸러 낸다
      const shown = (el as HTMLElement).checkVisibility({
        checkVisibilityCSS: true,
        contentVisibilityAuto: true,
      });
      return (
        shown &&
        r.width > 0 &&
        r.height > 0 &&
        cs.visibility !== 'hidden' &&
        el.closest('[inert]') === null
      );
    };
    const describe = (el: Element, i: number) => {
      const h = el as HTMLElement;
      return `${el.tagName.toLowerCase()}#${i}:${h.getAttribute('href') ?? h.getAttribute('aria-label') ?? (h.innerText || '').trim().slice(0, 30)}`;
    };
    return Array.from(document.querySelectorAll(sel))
      .filter(visible)
      .map((el, i) => describe(el, i));
  });
}

export interface TabWalkResult {
  /** Tab 으로 실제 방문한 요소 (DOM 순서 설명자) */
  visited: string[];
  /** 포커스 표시가 없는 요소 */
  noIndicator: string[];
  /** 같은 요소에 연속으로 갇힌 횟수가 임계를 넘으면 트랩으로 본다 */
  trapped: boolean;
}

/**
 * 문서 시작에서 Tab 을 N 번(N = 포커스 가능한 요소 수) 눌러 방문 순서를 기록한다. 각 포커스 요소의 표시(outline 또는 box-shadow)를 확인한다.
 * 같은 요소가 3번 이상 연속되면 키보드 트랩으로 판단한다.
 */
export async function walkTabOrder(page: Page): Promise<TabWalkResult> {
  const expected = await domOrderFocusables(page);
  // 문서 시작 위치로 포커스를 옮긴다
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.scrollTo(0, 0);
  });
  const visited: string[] = [];
  const noIndicator: string[] = [];
  let repeat = 0;
  let trapped = false;
  let prev = '';
  let firstId: string | undefined;
  // 날짜 입력은 내부 칸(연·월·일·달력 버튼)마다 Tab 정지가 있으므로 넉넉히 누르고, 한 바퀴 돌면(첫 요소로 돌아오면) 멈춘다
  for (let i = 0; i < expected.length * 2 + 10; i++) {
    await page.keyboard.press('Tab');
    const info = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      // 같은 라벨의 서로 다른 요소를 구분하기 위해 요소마다 번호를 붙인다 (같은 요소에 갇혔는지 판단)
      const w = window as unknown as { __walkSeq?: number };
      if (!el.dataset.walkId) el.dataset.walkId = String((w.__walkSeq = (w.__walkSeq ?? 0) + 1));
      const hasRing = (e: Element) => {
        const c = getComputedStyle(e);
        return (
          (c.outlineStyle !== 'none' && parseFloat(c.outlineWidth) > 0) ||
          (c.boxShadow !== 'none' && c.boxShadow !== '')
        );
      };
      // 포커스된 요소 자신, 또는 :focus-within 인 가까운 조상(라벨 등)에 포커스 링이 있으면 표시가 있는 것으로 본다
      let indicator = hasRing(el);
      for (
        let a = el.parentElement, depth = 0;
        !indicator && a && depth < 3;
        a = a.parentElement, depth++
      ) {
        if (a.matches(':focus-within') && hasRing(a)) indicator = true;
      }
      return {
        tag: el.tagName.toLowerCase(),
        multiStop: ['date', 'time', 'datetime-local', 'month', 'week'].includes(
          (el as HTMLInputElement).type ?? '',
        ),
        label:
          el.getAttribute('href') ??
          el.getAttribute('aria-label') ??
          (el.innerText || '').trim().slice(0, 30),
        indicator,
        id: el.dataset.walkId,
      };
    });
    if (!info) {
      prev = '';
      continue; // 브라우저 UI 나 문서 끝으로 나간 경우
    }
    if (firstId === undefined) firstId = info.id;
    else if (info.id === firstId) break; // 한 바퀴 돌았다
    // 날짜 입력의 내부 칸 이동은 같은 요소를 연속 방문하지만 트랩이 아니다
    if (info.multiStop && info.id === prev) continue;
    const key = `${info.tag}:${info.label}`;
    visited.push(key);
    if (!info.indicator) noIndicator.push(key);
    repeat = info.id === prev ? repeat + 1 : 0;
    if (repeat >= 2) trapped = true;
    prev = info.id ?? '';
  }
  return { visited, noIndicator, trapped };
}

/**
 * 키보드 점검: 트랩이 없고, 포커스 요소마다 표시가 있으며, 방문 순서가 DOM 순서(부분 수열)와 일치한다.
 * (화면 밖 요소나 포커스 순서를 바꾸는 tabindex 가 없으므로 방문 목록은 DOM 순서의 부분 수열이어야 한다)
 */
export async function expectKeyboardNavigable(page: Page, label = ''): Promise<void> {
  const expected = await domOrderFocusables(page);
  const walk = await walkTabOrder(page);
  expect(walk.trapped, `키보드 트랩 ${label}`).toBe(false);
  expect(walk.noIndicator, `포커스 표시 없음 ${label}`).toEqual([]);
  expect(walk.visited.length, `Tab 으로 방문한 요소 수 ${label}`).toBeGreaterThan(0);
  // 방문 순서가 DOM 순서와 같은지: 설명자의 "#index:" 부분을 떼고 라벨 열을 비교
  const strip = (s: string) => s.replace(/#\d+/, '');
  const domLabels = expected.map(strip);
  let cursor = 0;
  for (const v of walk.visited) {
    const at = domLabels.indexOf(v, cursor);
    expect(at, `방문 요소 "${v}" 가 DOM 순서(${label})를 따르지 않습니다`).toBeGreaterThanOrEqual(
      0,
    );
    cursor = at + 1;
  }
}
