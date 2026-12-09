// E2E 공용 UI 헬퍼
import { expect, type Page } from '@playwright/test';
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
 * 결과 대화상자(ResultDialog, 네이티브 <dialog>)를 확인한다.
 * 접근 가능한 이름은 "{수준} {제목}" 이다. 기본으로 확인 버튼을 눌러 닫는다
 * (열려 있는 동안 나머지 화면은 inert 이므로 다음 동작 전에 닫아야 한다).
 */
export async function expectResultDialog(
  page: Page,
  tone: ResultTone,
  text: string | RegExp,
  opts: { title?: string | RegExp; close?: boolean } = {},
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
  }
}
