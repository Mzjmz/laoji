/**
 * T41-12：/settings、/settings/about、/settings/legal、/settings/export。
 * axe 不计 incomplete，serious / critical 为 0。
 * 登出确认框打开时焦点在「取消」，Tab 只在框内循环，Esc 把焦点还给「退出登录」。
 * 导出按钮状态变化由 aria-live=polite 播报。设置页选择器用 getByRole。
 * 登录复用 e2e/helpers/login.ts。只在 Chromium 上跑。
 */
import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { loginOnboarded } from './helpers/login';

/** 附录 F common.loading，末尾是 U+2026。 */
const LOADING = '正在加载…';

async function serious(page: Page): Promise<string[]> {
  const results = await new AxeBuilder({ page }).analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .flatMap((v) =>
      v.nodes.slice(0, 3).map((n) => {
        const target = n.target
          .map((t) => (typeof t === 'string' ? t : JSON.stringify(t)))
          .join(' ');
        return `${v.id} ${v.impact} ${target}`.replace(/\s+/g, ' ').slice(0, 220);
      }),
    );
}

async function expectClean(page: Page, where: string) {
  const hits = await serious(page);
  expect(hits, `${where}\n${hits.join('\n')}`).toEqual([]);
}

async function openSettings(page: Page) {
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '设置', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: '账号', exact: true })).toBeVisible();
}

async function openSub(page: Page, name: string) {
  await page
    .getByRole('navigation', { name: '设置' })
    .getByRole('link', { name, exact: true })
    .click();
}

test.describe('设置页无障碍', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', '只在 Chromium 上跑');

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  test('账号、关于、协议、导出没有严重或极严重问题', async ({ page }) => {
    test.setTimeout(180_000);
    await loginOnboarded(page);
    await openSettings(page);
    await expectClean(page, '/settings');

    await openSub(page, '关于老己');
    await expect(page.getByRole('heading', { name: '关于老己', exact: true })).toBeVisible();
    await expectClean(page, '/settings/about');

    await openSub(page, '协议与隐私');
    await expect(page.getByRole('heading', { name: '协议与隐私', exact: true })).toBeVisible();
    await expectClean(page, '/settings/legal');

    await openSub(page, '数据导出');
    await expect(page.getByRole('heading', { name: '数据导出', exact: true })).toBeVisible();
    await expect(
      page.getByRole('region', { name: '数据导出' }).getByRole('button', { name: '导出' }),
    ).toBeEnabled();
    await expectClean(page, '/settings/export');
  });

  test('登出确认框焦点在取消，Esc 回到退出登录', async ({ page }) => {
    test.setTimeout(180_000);
    await loginOnboarded(page);
    await openSettings(page);

    const trigger = page.getByRole('button', { name: '退出登录' });
    await trigger.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: '退出登录' });
    const cancel = dialog.getByRole('button', { name: '取消' });
    const confirm = dialog.getByRole('button', { name: '退出登录' });
    await expect(cancel).toBeFocused();
    await expectClean(page, 'logout dialog');

    await page.keyboard.press('Tab');
    await expect(confirm).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(cancel).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(confirm).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect.poll(() => new URL(page.url()).pathname).toBe('/settings');

    await trigger.click();
    await expect(cancel).toBeFocused();
    await confirm.click();
    await expect.poll(() => new URL(page.url()).pathname).toBe('/login');
    await expect(page.getByRole('button', { name: '邮箱登录' })).toBeVisible();
  });

  test('导出按钮状态变化由 aria-live 播报', async ({ page }) => {
    test.setTimeout(180_000);
    await loginOnboarded(page);
    await openSettings(page);
    await openSub(page, '数据导出');
    const panel = page.getByRole('region', { name: '数据导出' });
    const status = panel.getByRole('status');
    await expect(status).toHaveAttribute('aria-live', 'polite');
    await expect(status).toHaveText('导出');
    await panel.getByRole('button', { name: '导出' }).click();
    await expect(status).toHaveText(LOADING);
    await expect(status).toHaveText('下载');
    await expect(panel.getByRole('link', { name: '下载' })).toBeVisible();
  });
});
