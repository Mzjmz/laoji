/**
 * T41-09：知识库列表、新建、条目详情和编辑。
 * axe 不计 incomplete，只要 serious / critical 为 0。
 * 弹窗打开后焦点进入，Esc 关闭并把焦点还给触发按钮。分类菜单用键盘打开。
 * 登录后的跳转走客户端路由，access token 只在内存里。
 */
import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { loginOnboarded } from './helpers/login';

const SEEDED_TITLE = '星型模型和雪花模型的区别';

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

async function expectClean(page: Page) {
  const hits = await serious(page);
  expect(hits, hits.join('\n')).toEqual([]);
}

async function push(page: Page, href: string) {
  const landed = page.waitForURL((url) => url.pathname === href, { timeout: 15_000 });
  await page.evaluate((to) => {
    const nav = (window as { next?: { router?: { push: (h: string) => void } } }).next?.router;
    if (!nav) throw new Error('next router missing');
    nav.push(to);
  }, href);
  await landed;
}

async function openFrom(page: Page, name: string | RegExp) {
  const trigger = page.getByRole('button', { name });
  await trigger.focus();
  await page.keyboard.press('Enter');
  return trigger;
}

test.describe('知识库无障碍', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', '只在 Chromium 上跑');

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  test('列表、新建、详情、编辑没有严重或极严重问题', async ({ page }) => {
    test.setTimeout(180_000);
    await loginOnboarded(page);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expectClean(page);

    await push(page, '/knowledge/new');
    await expect(page.getByRole('heading', { name: '新建笔记' })).toBeVisible();
    await expectClean(page);

    await push(page, '/knowledge');
    await expect(page.locator('[data-page="P04"]')).toBeVisible();
    await page.getByRole('link', { name: SEEDED_TITLE }).click();
    await expect(page.locator('[data-page="P05-detail"]')).toBeVisible();
    await expect(page.getByRole('heading', { name: SEEDED_TITLE })).toBeVisible();
    await expectClean(page);

    await page.getByRole('link', { name: '编辑' }).click();
    await expect(page.locator('[data-page="P05-edit"]')).toBeVisible();
    await expect(page.getByRole('textbox', { name: '标题' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: '详解' })).toBeVisible();
    await expectClean(page);
  });

  test('弹窗焦点进入，Esc 回到触发按钮', async ({ page }) => {
    test.setTimeout(180_000);
    await loginOnboarded(page);

    const create = await openFrom(page, '新建空间');
    const createDialog = page.getByRole('dialog', { name: '新建空间' });
    await expect(createDialog.getByRole('textbox', { name: '空间名' })).toBeFocused();
    await expectClean(page);
    await page.keyboard.press('Escape');
    await expect(createDialog).toBeHidden();
    await expect(create).toBeFocused();

    const record = await openFrom(page, '录入');
    const drawer = page.getByRole('dialog', { name: '录入' });
    await expect(drawer.getByRole('tab', { name: '手写 / 粘贴' })).toBeFocused();
    await expect(drawer.getByRole('textbox', { name: '写下或粘贴笔记' })).toBeVisible();
    await expectClean(page);
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(record).toBeFocused();

    const removeCategory = await openFrom(page, '删除 数据建模');
    const categoryDialog = page.getByRole('dialog', { name: /确定删除分类「数据建模」/ });
    await expect(categoryDialog.getByRole('button', { name: '取消' })).toBeFocused();
    await expectClean(page);
    await page.keyboard.press('Escape');
    await expect(categoryDialog).toBeHidden();
    await expect(removeCategory).toBeFocused();

    const removeSpace = await openFrom(page, '删除空间');
    const spaceDialog = page.getByRole('dialog', { name: /删除空间「数据开发」/ });
    await expect(spaceDialog.getByRole('button', { name: '取消' })).toBeFocused();
    await expectClean(page);
    await page.keyboard.press('Escape');
    await expect(spaceDialog).toBeHidden();
    await expect(removeSpace).toBeFocused();
  });

  test('分类菜单可用键盘打开，Esc 把焦点还回分类', async ({ page }) => {
    await loginOnboarded(page);
    const link = page.getByRole('link', { name: /数据建模/ });
    await link.focus();
    await page.keyboard.press('Alt+ArrowDown');
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    await expect(page.getByRole('menuitem', { name: '重命名' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('menuitem', { name: '删除' })).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(page.getByRole('menuitem', { name: '重命名' })).toBeFocused();
    await expectClean(page);
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(link).toBeFocused();
  });

  test('编辑页离开确认框焦点在继续编辑，Esc 回到取消', async ({ page }) => {
    await loginOnboarded(page);
    await page.getByRole('link', { name: SEEDED_TITLE }).click();
    await page.getByRole('link', { name: '编辑' }).click();
    await expect(page.locator('[data-page="P05-edit"]')).toBeVisible();
    const title = page.getByRole('textbox', { name: '标题' });
    await title.fill('没保存的修改');
    const cancel = page.getByRole('button', { name: '取消' });
    await cancel.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: '还有未保存的修改' });
    await expect(dialog.getByRole('button', { name: '继续编辑' })).toBeFocused();
    await expectClean(page);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(cancel).toBeFocused();
  });
});
