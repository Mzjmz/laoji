/**
 * T41-08：/login 的 axe（label、button-name、link-name、aria-*）
 * 不得有 serious/critical。邮箱、协议勾选、获取验证码、验证码输入可依次 Tab 到，
 * Enter 与 Space 可操作，键盘焦点可见。
 * 打开弹层复用 e2e/helpers/login.ts。只在 Chromium 上跑。
 */
import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { openEmailDialog, OTP } from './helpers/login';

const AXE_RULE = /^(label|button-name|link-name|aria-)/;

test.skip(({ browserName }) => browserName !== 'chromium', '登录无障碍只在 Chromium 上跑');

async function seriousAxe(page: Page): Promise<string[]> {
  const results = await new AxeBuilder({ page }).analyze();
  return results.violations
    .filter((v) => AXE_RULE.test(v.id) && (v.impact === 'serious' || v.impact === 'critical'))
    .flatMap((v) =>
      v.nodes.slice(0, 4).map((n) => {
        const target = n.target
          .map((t) => (typeof t === 'string' ? t : JSON.stringify(t)))
          .join(' ');
        const line = (n.failureSummary ?? '').split('\n')[0] ?? '';
        return `${v.id} ${v.impact} ${target} ${line}`.replace(/\s+/g, ' ').slice(0, 240);
      }),
    );
}

/** 焦点环是内描边，父级 overflow 裁不掉。开发浮层不在登录页里，跳过。 */
async function expectFocusRing(page: Page) {
  const detail = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body || el === document.documentElement) return 'skip';
    if (!el.closest('main, [role="dialog"]')) return 'skip';
    const style = getComputedStyle(el);
    const width = Number.parseFloat(style.outlineWidth);
    const color = style.outlineColor;
    const transparent = color === 'transparent' || color === 'rgba(0, 0, 0, 0)';
    if (style.outlineStyle !== 'none' && width >= 1 && !transparent) return 'ok';
    const id = el.getAttribute('data-testid') || el.getAttribute('aria-label') || el.tagName;
    return `${id} outline=${style.outlineStyle} ${style.outlineWidth} ${color}`;
  });
  if (detail === 'skip') return;
  expect(detail).toBe('ok');
}

async function activeKey(page: Page): Promise<string> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return '';
    return (
      el.getAttribute('data-testid') ||
      el.getAttribute('aria-label') ||
      (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 24)
    );
  });
}

/** 从当前焦点沿 Tab 走到目标。 */
async function tabTo(page: Page, testId: string) {
  for (let i = 0; i < 20; i++) {
    if ((await activeKey(page)) === testId) {
      await expectFocusRing(page);
      return;
    }
    await page.keyboard.press('Tab');
  }
  throw new Error(`Tab 未到达 ${testId}，停在 ${await activeKey(page)}`);
}

test('P01 与邮箱弹层：axe 无严重问题，Tab 顺序与焦点可见', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('button', { name: '邮箱登录' })).toBeVisible();
  expect(await seriousAxe(page), 'P01').toEqual([]);

  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const seen = new Set<string>();
  for (let i = 0; i < 12 && seen.size < 3; i++) {
    await page.keyboard.press('Tab');
    const key = await activeKey(page);
    if (key === 'email-login' || key === 'wechat-login' || key === 'terms') {
      seen.add(key);
      await expectFocusRing(page);
    }
  }
  expect([...seen].sort()).toEqual(['email-login', 'terms', 'wechat-login']);

  const dialog = await openEmailDialog(page);
  await expect(dialog.getByRole('textbox', { name: '邮箱' })).toBeFocused();
  expect(await seriousAxe(page), 'P02').toEqual([]);

  const order: string[] = [];
  for (let i = 0; i < 16; i++) {
    const key = await activeKey(page);
    if (i > 0 && key === order[0]) break;
    order.push(key);
    await expectFocusRing(page);
    await page.keyboard.press('Tab');
  }
  const at = (id: string) => {
    const index = order.indexOf(id);
    expect(index, order.join(' > ')).toBeGreaterThanOrEqual(0);
    return index;
  };
  const email = at('email');
  const terms = at('terms');
  const send = at('send-code');
  const code = at('code');
  expect(email).toBeLessThan(terms);
  expect(terms).toBeLessThan(send);
  expect(send).toBeLessThan(code);
});

test('邮箱、协议、获取验证码、验证码可用 Space 操作', async ({ page }) => {
  const dialog = await openEmailDialog(page);
  const email = dialog.getByRole('textbox', { name: '邮箱' });
  const terms = dialog.getByRole('checkbox', { name: /我已阅读并同意/ });
  const code = dialog.getByRole('textbox', { name: '验证码' });

  await expect(email).toBeFocused();
  await expectFocusRing(page);
  // type=email 不接收空格，焦点留在邮箱框。字母可以输入。Enter 提交时验证码不足，弹层还在。
  await page.keyboard.press('Space');
  await expect(email).toBeFocused();
  await expect(email).toHaveValue('');
  await page.keyboard.type('new@example.com');
  await expect(email).toHaveValue('new@example.com');
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();

  await tabTo(page, 'terms');
  await expect(terms).toBeChecked();
  await page.keyboard.press('Space');
  await expect(terms).not.toBeChecked();
  await page.keyboard.press('Enter');
  await expect(terms).toBeChecked();

  await tabTo(page, 'send-code');
  await page.keyboard.press('Space');
  const cooling = dialog.getByRole('button', { name: /\d+s 后重发/ });
  await expect(cooling).toBeDisabled();

  await tabTo(page, 'code');
  await page.keyboard.press('Space');
  await expect(code).toHaveValue('');
  await page.keyboard.type(OTP);
  await expect(code).toHaveValue(OTP);
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-page="P03"]')).toBeVisible();
});

test('获取验证码可用 Enter 操作', async ({ page }) => {
  const dialog = await openEmailDialog(page);
  await dialog.getByRole('textbox', { name: '邮箱' }).fill('new@example.com');
  await tabTo(page, 'send-code');
  await page.keyboard.press('Enter');
  const send = dialog.getByRole('button', { name: /\d+s 后重发/ });
  await expect(send).toBeDisabled();
});
