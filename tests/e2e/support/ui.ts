// E2E 공용 UI 헬퍼
import { expect, type Locator, type Page } from '@playwright/test';
import { E2E_ADMIN_PASSWORD, E2E_ADMIN_USERNAME } from './env';

/** 로그인 화면으로 관리자 로그인 (설정 화면으로 이동) */
export async function loginViaUi(page: Page): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('아이디').fill(E2E_ADMIN_USERNAME);
  await page.getByLabel('비밀번호').fill(E2E_ADMIN_PASSWORD);
  await page.getByRole('button', { name: '로그인' }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByRole('heading', { name: '회사 검색' })).toBeVisible();
}

export type ResultTone = '완료' | '오류' | '안내';

/**
 * 대화상자가 닫힌 뒤 포커스가 자리를 잡을 때까지 기다린다.
 * ResultDialog 의 포커스 복원(`useResultDialog`)은 닫힌 직후가 아니라 React 효과로 한 박자 늦게(새로고침·전환이
 * 끝난 뒤) 일어난다. 그 전에 spec 이 다음 동작을 시작하면 늦게 도착한 target.focus() 가 spec 의 입력을 가로챈다.
 * 안정 조건: activeElement 가 body 도 아니고 <dialog> 안도 아니며, 연속한 두 프레임 동안 같은 요소로 유지됨.
 */
async function expectFocusSettled(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            new Promise<boolean>((resolve) => {
              const first = document.activeElement;
              const usable = (el: Element | null) =>
                el !== null &&
                el !== document.body &&
                el !== document.documentElement &&
                el.closest('dialog') === null;
              if (!usable(first)) {
                resolve(false);
                return;
              }
              requestAnimationFrame(() =>
                requestAnimationFrame(() => resolve(document.activeElement === first)),
              );
            }),
        ),
      {
        message: '대화상자를 닫은 뒤 포커스가 다이얼로그 밖의 요소로 자리 잡지 않았습니다',
        timeout: 5_000,
      },
    )
    .toBe(true);
}

/**
 * 결과 대화상자(ResultDialog, 네이티브 <dialog>)를 확인한다.
 * 접근 가능한 이름은 "{수준} {제목}" 이다. 기본으로 확인 버튼을 눌러 닫는다
 * (열려 있는 동안 나머지 화면은 inert 이므로 다음 동작 전에 닫아야 한다).
 *
 * 닫은 뒤 `opts.focus` (기본 'settled'):
 * - 'settled': 포커스가 다이얼로그 밖의 요소로 자리 잡을 때까지 기다린다 (늦은 포커스 복원 경합 방지)
 * - Locator: 그 요소가 포커스를 가질 때까지 기다린다 (`toBeFocused`)
 * - 'none': 기다리지 않는다 (포커스가 정당하게 body 에 남는 흐름용)
 */
export async function expectResultDialog(
  page: Page,
  tone: ResultTone,
  text: string | RegExp,
  opts: { title?: string | RegExp; close?: boolean; focus?: Locator | 'settled' | 'none' } = {},
): Promise<void> {
  const dialog = page.getByRole('dialog', { name: new RegExp(`^${tone}`) });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(text);
  if (opts.title !== undefined) {
    await expect(dialog.getByRole('heading', { level: 2, name: opts.title })).toBeVisible();
  }
  if (opts.close !== false) {
    await dialog.getByRole('button', { name: '확인' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const focus = opts.focus ?? 'settled';
    if (focus === 'settled') await expectFocusSettled(page);
    else if (focus !== 'none') await expect(focus).toBeFocused();
  }
}

/**
 * 요소가 하이드레이션되어 React 이벤트 핸들러가 붙을 때까지 기다린다.
 * 서버 렌더링된 제어 입력(controlled input)은 하이드레이션 전에 fill 하면 입력값이
 * 하이드레이션 시점에 상태 값으로 되돌려져 사라지므로(저장 버튼이 계속 비활성 등), 첫 입력 전에 호출한다.
 * React 는 하이드레이션할 때 DOM 노드에 `__reactProps$…` 키를 붙인다.
 */
export async function waitForHydrated(locator: Locator): Promise<void> {
  await expect
    .poll(
      () => locator.evaluate((el) => Object.keys(el).some((k) => k.startsWith('__reactProps$'))),
      { message: '요소가 하이드레이션되지 않았습니다', timeout: 15_000 },
    )
    .toBe(true);
}

/** 하이드레이션을 기다린 뒤 입력한다 (서버 렌더링 직후 fill 이 유실되는 경합 방지) */
export async function fillHydrated(locator: Locator, value: string): Promise<void> {
  await waitForHydrated(locator);
  await locator.fill(value);
  await expect(locator).toHaveValue(value);
}
