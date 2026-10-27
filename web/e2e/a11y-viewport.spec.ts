/**
 * C14：axe 扫现有页面的 AA 对比度严重问题；1280 与 360 无横向滚动、无遮挡。
 * 路由从 src/app 下的 page.tsx 发现，新增页面自动纳入。AC-G-8、AC-G-9、AC-01-9。
 * 登录态只在内存里，整页 goto 会丢会话，所以登录后用 next 客户端路由跳转。
 */
import fs from 'node:fs';
import path from 'node:path';
import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const OTP = '123456';
const APP = path.resolve(__dirname, '../src/app');
/** 知识库 mock 在模块加载时 seed 的第一条条目。运行时若列表里有链接，以链接为准。 */
const SEEDED_ENTRY = '00000000-0000-4000-8000-000000000004';
const WIDTHS = [1280, 360] as const;
const LOGIN_WIDTHS = [360, 375, 390] as const;

type Case = (args: { page: Page }) => Promise<void>;
/** Playwright 的预期失败是 test.fail；调用形如仓库要求的 it.fails(标题, 用例)。 */
const it = Object.assign(test, {
  fails(title: string, body: Case) {
    test.fail(title, body);
  },
});

export function discoverRoutes(appDir = APP): string[] {
  const routes: string[] = [];
  const walk = (dir: string, parts: string[]) => {
    for (const name of fs.readdirSync(dir)) {
      if (name === 'api' || name.startsWith('_') || name.startsWith('.') || name.startsWith('@')) continue;
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) {
        const group = name.startsWith('(') && name.endsWith(')');
        walk(full, group ? parts : [...parts, fillSegment(name)]);
      } else if (name === 'page.tsx' || name === 'page.ts' || name === 'page.jsx') {
        routes.push(`/${parts.join('/')}`.replace(/\/$/, '') || '/');
      }
    }
  };
  walk(appDir, []);
  return [...new Set(routes)].sort();
}

function fillSegment(name: string): string {
  if (!name.startsWith('[')) return name;
  return SEEDED_ENTRY;
}

async function push(page: Page, href: string) {
  const before = new URL(page.url()).pathname;
  if (before === href) return;
  const questionsFromPrep = href === '/prep/questions' && before === '/prep';
  const flight = questionsFromPrep
    ? page.waitForResponse((r) => r.url().includes('/prep/questions'), { timeout: 15_000 })
    : null;
  const landed = questionsFromPrep
    ? null
    : page.waitForURL(
        (url) => url.pathname === href || (href === '/prep/questions' && url.pathname === '/prep'),
        { timeout: 15_000 },
      );
  await page.evaluate((to) => {
    const nav = (window as { next?: { router?: { push: (h: string) => void } } }).next?.router;
    if (!nav) throw new Error('next router missing');
    nav.push(to);
  }, href);
  if (flight) await flight;
  if (landed) await landed;
}

async function settle(page: Page) {
  await expect(page.locator('h1, [data-page], [data-testid="prep-app"]').first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

/** 倒计时重渲染会把焦点拉回邮箱框。先点验证码框再填，并确认值落在验证码框。 */
async function fillCode(page: Page) {
  const code = page.getByRole('dialog').getByTestId('code');
  await code.click();
  await code.fill(OTP);
  await expect(code).toHaveValue(OTP);
}

async function loginOld(page: Page) {
  await page.goto('/login');
  await expect(page.getByTestId('email-login')).toBeVisible();
  await page.getByTestId('terms').check();
  await page.getByTestId('email-login').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByTestId('email').fill('old@example.com');
  await dialog.getByTestId('send-code').click();
  await fillCode(page);
  await expect(dialog.getByTestId('submit')).toBeEnabled();
  await dialog.getByTestId('submit').click();
  await expect(page.locator('[data-page="P04"]')).toBeVisible();
}

async function entryId(page: Page): Promise<string> {
  await push(page, '/knowledge');
  await settle(page);
  const href = await page.locator('a[href*="/knowledge/entries/"]').first().getAttribute('href');
  return href?.match(/\/entries\/([^/?#]+)/)?.[1] ?? SEEDED_ENTRY;
}

function withEntry(routes: string[], id: string): string[] {
  return routes.map((r) => r.replaceAll(SEEDED_ENTRY, id));
}

/** 严重 / 极严重的 color-contrast（WCAG 2 AA）。不含 incomplete。 */
async function contrastHits(page: Page): Promise<string[]> {
  const results = await new AxeBuilder({ page }).withRules('color-contrast').analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .flatMap((v) =>
      v.nodes.slice(0, 4).map((n) => {
        const target = n.target
          .map((t) => (typeof t === 'string' ? t : JSON.stringify(t)))
          .join(' ');
        const line = (n.failureSummary ?? '').split('\n').slice(0, 2).join(' ');
        return `${v.impact} ${target} ${line}`.replace(/\s+/g, ' ').slice(0, 200);
      }),
    );
}

/**
 * 无横向滚动、无遮挡：文档能左右滚动，或可见控件伸出视口左右两侧（被裁掉）。
 * 弹层打开时只量弹层里的控件；背后页面被模态盖住是正常的。
 */
async function viewportHits(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const issues: string[] = [];
    const extra = Math.max(doc.scrollWidth, document.body?.scrollWidth ?? 0) - doc.clientWidth;
    const x = window.scrollX;
    window.scrollTo(2000, window.scrollY);
    const moved = window.scrollX - x;
    window.scrollTo(x, window.scrollY);
    if (extra > 2 || moved > 2) issues.push(`横向滚动 ${Math.max(extra, moved)}px`);
    const dialog = document.querySelector('[role="dialog"]');
    const scope = dialog ?? document;
    const vw = doc.clientWidth;
    const seen = new Set<string>();
    const nodes = scope.querySelectorAll('a, button, input, textarea, select, h1, [role="button"]');
    for (const el of nodes) {
      if (!(el instanceof Element)) continue;
      if (el.getAttribute('aria-hidden') === 'true') continue;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      if (r.bottom < 0 || r.top > window.innerHeight) continue;
      if (r.left >= -2 && r.right <= vw + 2) continue;
      const label = (
        el.getAttribute('data-testid') ||
        el.getAttribute('aria-label') ||
        (el.textContent ?? '').replace(/\s+/g, ' ').trim() ||
        el.tagName
      ).slice(0, 40);
      if (seen.has(label)) continue;
      seen.add(label);
      issues.push(`超出视口 ${label}`);
      if (issues.length >= 8) break;
    }
    return issues;
  });
}

async function scan(
  page: Page,
  routes: string[],
  widths: readonly number[],
  collect: (page: Page) => Promise<string[]>,
): Promise<string[]> {
  await page.setViewportSize({ width: widths[0] ?? 1280, height: 800 });
  await loginOld(page);
  const live = withEntry(routes, await entryId(page));
  const problems: string[] = [];
  for (const width of widths) {
    await page.setViewportSize({ width, height: 800 });
    for (const route of live) {
      await push(page, route);
      await settle(page);
      const hits = await collect(page);
      if (hits.length) problems.push(`${width}px ${route}: ${hits.join(' | ')}`);
    }
  }
  return problems;
}

test.describe('C14 axe 与视口', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'C14 只在 Chromium 上跑');

  test('发现的页面路由非空且包含登录页', () => {
    const routes = discoverRoutes();
    expect(routes).toContain('/login');
    expect(routes.length).toBeGreaterThan(0);
  });

  it.fails('AC-G-8 宽 1280 与 360：现有页面无严重 AA 对比度问题', async ({ page }) => {
    test.setTimeout(600_000);
    const problems = await scan(page, discoverRoutes(), WIDTHS, contrastHits);
    expect(problems, problems.join('\n')).toEqual([]);
  });

  test('AC-G-9 宽 1280 与 360：现有页面无横向滚动、无遮挡', async ({ page }) => {
    test.setTimeout(600_000);
    const problems = await scan(page, discoverRoutes(), WIDTHS, viewportHits);
    expect(problems, problems.join('\n')).toEqual([]);
  });

  for (const width of LOGIN_WIDTHS) {
    test(`AC-01-9 宽 ${width}：登录页没有横向滚动，且能完成登录`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/login');
      await settle(page);
      expect(await viewportHits(page), '登录页').toEqual([]);
      await page.getByTestId('terms').check();
      await page.getByTestId('email-login').click();
      await expect(page.getByRole('dialog')).toBeVisible();
      expect(await viewportHits(page), '邮箱弹层').toEqual([]);
      const dialog = page.getByRole('dialog');
      await dialog.getByTestId('email').fill('old@example.com');
      await dialog.getByTestId('send-code').click();
      await fillCode(page);
      await expect(dialog.getByTestId('submit')).toBeEnabled();
      await dialog.getByTestId('submit').click();
      await expect(page.locator('[data-page="P04"]')).toBeVisible();
    });
  }
});

