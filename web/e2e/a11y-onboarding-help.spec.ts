/**
 * T42-10：/onboarding、/help、/help/resume-privacy。
 * axe 不计 incomplete，serious / critical 为 0。
 * 岗位卡是 checkbox（与 smoke AC-03-1 的 getByRole('checkbox') 相同），Space 与 Enter 可勾选。
 * 未选时主按钮 disabled，无障碍描述是已有的 onboarding.need_role（S28）。
 * 标题从 h1 起，层级不跳。不改可见文字。
 * 登录复用 e2e/helpers/login.ts。只在 Chromium 上跑。
 */
import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { verify } from './helpers/login';

test.skip(({ browserName }) => browserName !== 'chromium', '引导与帮助无障碍只在 Chromium 上跑');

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

/** 可见标题从 h1 起，相邻层级最多升 1。 */
async function headingIssues(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const heads = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6')].filter((el) => {
      if (!(el instanceof HTMLElement)) return false;
      if (el.closest('[aria-hidden="true"]')) return false;
      const style = getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden';
    });
    if (heads.length === 0) return ['没有标题'];
    const issues: string[] = [];
    let prev = 0;
    for (const el of heads) {
      const level = Number(el.tagName.slice(1));
      const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 24);
      if (prev === 0 && level !== 1) issues.push(`首个标题是 h${level} ${text}`);
      else if (prev > 0 && level > prev + 1) issues.push(`h${prev} 跳到 h${level} ${text}`);
      prev = level;
    }
    return issues;
  });
}

async function expectHeadings(page: Page, where: string) {
  const issues = await headingIssues(page);
  expect(issues, where).toEqual([]);
}

test('帮助页与简历隐私页没有严重问题，标题连续', async ({ page }) => {
  await page.goto('/help');
  await expect(page.getByRole('heading', { level: 1, name: '简历隐私怎么处理' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2 })).toHaveCount(6);
  await expectHeadings(page, '/help');
  await expectClean(page, '/help');

  await page.goto('/help/resume-privacy');
  await expect(page.getByRole('heading', { level: 1, name: '简历隐私怎么处理' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2 })).toHaveCount(6);
  await expect(page.locator('#help-resume-privacy-title')).toHaveCount(1);
  await expectHeadings(page, '/help/resume-privacy');
  await expectClean(page, '/help/resume-privacy');
});

test('引导页岗位卡可键盘勾选，未选时主按钮可被读屏识别', async ({ page }) => {
  test.setTimeout(120_000);
  await verify(page, 'new@example.com');
  await expect(page.locator('[data-page="P03"]')).toBeVisible();
  await expect(
    page.getByRole('heading', { level: 1, name: '嗨，先选一下你的目标岗位' }),
  ).toBeVisible();
  await expectHeadings(page, '/onboarding');
  await expectClean(page, '/onboarding 未选');

  const confirm = page.getByTestId('onboarding-confirm');
  const hint = page.locator('[data-cell="S28"]');
  await expect(confirm).toBeDisabled();
  await expect(hint).toBeVisible();
  const hintText = ((await hint.textContent()) ?? '').trim();
  expect(hintText.length).toBeGreaterThan(0);
  await expect(confirm).toHaveAttribute('aria-describedby', 'onboarding-need-role');
  await expect(confirm).toHaveAccessibleDescription(hintText);
  expect(await confirm.ariaSnapshot()).toContain('disabled');

  const cards = page.getByRole('group', { name: /可多选/ }).getByRole('checkbox');
  await expect(cards).toHaveCount(3);
  const dw = page.getByRole('checkbox', { name: /数据仓库/ });
  const dev = page.getByRole('checkbox', { name: /^数据开发/ });
  await expect(dw).not.toBeChecked();

  await dw.focus();
  await expect(dw).toBeFocused();
  await page.keyboard.press('Space');
  await expect(dw).toBeChecked();
  await expect(confirm).toBeEnabled();
  await expect(hint).toHaveCount(0);
  await expect(confirm).not.toHaveAttribute('aria-describedby', /.+/);
  await expectClean(page, '/onboarding 已选');

  await page.keyboard.press('Enter');
  await expect(dw).not.toBeChecked();
  await expect(confirm).toBeDisabled();
  await expect(page.locator('[data-cell="S28"]')).toBeVisible();
  await expect(confirm).toHaveAccessibleDescription(hintText);

  await dev.focus();
  await page.keyboard.press('Space');
  await expect(dev).toBeChecked();
  await dw.focus();
  await page.keyboard.press('Enter');
  await expect(dw).toBeChecked();
  await expect(dev).toBeChecked();
  await expect(confirm).toBeEnabled();
  await expect(confirm).toHaveAccessibleName(/已选 2 个/);
});
