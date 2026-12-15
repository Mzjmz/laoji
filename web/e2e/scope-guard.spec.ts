/**
 * T47-08：AC-G-1 / AC-G-2 范围护栏。
 * 浏览器 MSW，只在 Chromium 上跑。登录用 e2e/helpers/login.ts。
 * 走主导航和从这些页点进去的搜索、条目、录入。设置从顶栏用户菜单进，再走进设置子页。
 * 不重复 tests/components/achievement-soon 的组件单测，不改业务 src。
 */
import { expect, test, type Page } from '@playwright/test';
import { t } from '@/lib/i18n';
import { openAskPanel } from './helpers/ask';
import { loginOnboarded } from './helpers/login';
import { openSettings } from './helpers/shell';

test.use({ viewport: { width: 1440, height: 900 } });
test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

const SEEDED = '星型模型和雪花模型的区别';
const SOON = '即将开放';
const PHASE2 = /模拟面试|面试复盘|面试辅助/;
const PDF =
  /PDF\s*导出|导出\s*(?:为\s*)?PDF|PDF\s*export|export\s*(?:as\s*|to\s*)?PDF|download\s*PDF|下载\s*PDF/i;
const STUDY = /复习/;
const SOCIAL = /社交|分享广场|\bsocial\b/i;
const SYNC = /多端同步|云同步|数据同步|账号同步|(?:^|\s)(?:同步|sync)(?:\s|$)/i;
const SEGMENT =
  /^(?:mock-interview|interview-review|interview-assist|debrief|模拟面试|面试复盘|面试辅助|pdf|pdf-export|export-pdf|review|reviews|study|复习|social|community|社交|sync|cloud-sync|多端同步)$/i;
const WX = /weixin\.qq\.com|wx\.qq\.com/i;

const GREY_STEPS = [
  ['step-3', '面试辅助'],
  ['step-4', '模拟面试'],
  ['step-5', '面试复盘'],
] as const;

type Control = { name: string; href: string; disabled: boolean };

function watch(page: Page) {
  const wechat: string[] = [];
  const achievement: string[] = [];
  page.on('request', (request) => {
    const url = request.url();
    if (WX.test(url)) {
      const parsed = new URL(url);
      wechat.push(`${parsed.host}${parsed.pathname}`);
    }
    if (/achievement/i.test(url)) achievement.push(`${request.method()} ${new URL(url).pathname}`);
  });
  return { wechat, achievement };
}

function mainLink(page: Page, name: string) {
  return page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name, exact: true });
}

function settingsLink(page: Page, name: string) {
  return page.getByRole('navigation', { name: '设置' }).getByRole('link', { name, exact: true });
}

function pathSegments(href: string): string[] {
  if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('javascript:'))
    return [];
  try {
    return new URL(href, 'http://127.0.0.1').pathname.split('/').filter(Boolean);
  } catch {
    return [];
  }
}

async function controls(page: Page): Promise<Control[]> {
  return page.locator('a, button, [role="link"], [role="button"]').evaluateAll((els) =>
    els.map((el) => ({
      name: (el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim(),
      href: el.getAttribute('href') || '',
      disabled:
        el.hasAttribute('disabled') ||
        el.getAttribute('aria-disabled') === 'true' ||
        (el instanceof HTMLButtonElement && el.disabled),
    })),
  );
}

/** 可用的二期面试入口，以及 PDF 导出 / 复习 / 社交 / 同步入口。灰态面试步骤不算。 */
async function scopeHits(page: Page, where: string): Promise<string[]> {
  const hits: string[] = [];
  for (const row of await controls(page)) {
    if (PHASE2.test(row.name) && !row.disabled) hits.push(`${where} 可用 ${row.name}`);
    if (PDF.test(row.name)) hits.push(`${where} PDF 导出 ${row.name}`);
    if (STUDY.test(row.name)) hits.push(`${where} 复习 ${row.name}`);
    if (SOCIAL.test(row.name)) hits.push(`${where} 社交 ${row.name}`);
    if (SYNC.test(row.name)) hits.push(`${where} 同步 ${row.name}`);
    if (WX.test(row.href)) hits.push(`${where} 微信 ${row.href}`);
    for (const seg of pathSegments(row.href)) {
      if (SEGMENT.test(decodeURIComponent(seg))) hits.push(`${where} 路由 /${seg}`);
    }
  }
  return hits;
}

async function assertNoScopeHits(page: Page, where: string) {
  const hits = await scopeHits(page, where);
  expect(hits, hits.join('\n')).toEqual([]);
}

/** 二期三步收成 steps-locked，文案是 prep.steps_locked。点它不离开本页，也没有可点的入口。 */
async function assertGreySteps(page: Page) {
  const stayed = page.url();
  const locked = page.getByTestId('steps-locked');
  await expect(locked).toBeVisible();
  await expect(locked).toHaveAttribute('aria-disabled', 'true');
  await expect(locked).toHaveAttribute('data-copy-key', 'prep.steps_locked');
  await expect(locked).toHaveText(t('prep.steps_locked'));
  expect(t('prep.steps_locked')).toContain(SOON);
  expect(
    await locked.evaluate((el) => ({
      tag: el.tagName,
      href: el.getAttribute('href'),
      owner: el.closest('a, button')?.tagName ?? '',
    })),
  ).toEqual({ tag: 'P', href: null, owner: '' });
  await locked.click();
  await expect(page).toHaveURL(stayed);
  for (const [, label] of GREY_STEPS) {
    await expect(page.getByRole('link', { name: label, exact: true })).toHaveCount(0);
  }
}

/** P04 / P05 / P06 / P08 共用左栏这一张；P14 是成就墙。只读静态文案。 */
async function assertSoon(page: Page, label: '知识园丁' | '成就墙', where: string) {
  const card = page.locator('[data-achievement]', { hasText: label });
  await expect(card, where).toHaveCount(1);
  await expect(card).toBeVisible();
  const text = (await card.innerText()).replace(/\s+/g, '');
  expect(text, `${where} 应只有静态${SOON}`).toBe(`${label}${SOON}`);
  expect(text, `${where} 出现数字`).not.toMatch(/\d/);
  expect(text, `${where} 出现 Lv`).not.toMatch(/Lv/i);
  await expect(card.locator('[role="progressbar"], progress, meter, [aria-valuenow]')).toHaveCount(
    0,
  );
  await expect(card.locator('a, button, [role="link"], [role="button"]')).toHaveCount(0);
  await expect(card.locator('[data-copy-key="prep.coming_soon"]')).toHaveText(SOON);
}

async function walk(page: Page, onSurface: (where: string) => Promise<void>) {
  await loginOnboarded(page);
  await expect(page.locator('[data-page="P04"]')).toBeVisible();
  await onSurface('P04');
  const ask = await openAskPanel(page);
  await expect(ask).toBeVisible();
  await expect(ask.getByRole('heading', { name: '问老己' })).toBeVisible();
  await onSurface('P08');

  await page.getByTestId('entry-card').getByRole('link', { name: SEEDED, exact: true }).click();
  await expect(page.locator('[data-page="P05-detail"]')).toBeVisible();
  await onSurface('P05');

  await mainLink(page, '知识库').click();
  await expect(page.locator('[data-page="P04"]')).toBeVisible();
  await page.getByRole('button', { name: '录入', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '录入' })).toBeVisible();
  await expect(page.locator('[data-page="P06-drawer"]')).toBeVisible();
  await onSurface('P06');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: '录入' })).toBeHidden();

  await page.getByRole('link', { name: '搜索', exact: true }).click();
  await expect(page.locator('[data-page="P07"]')).toBeVisible();
  await onSurface('P07');

  await mainLink(page, '对话').click();
  await expect(page.locator('[data-page="P12"]')).toBeVisible();
  await onSurface('P12');

  await mainLink(page, '面试准备').click();
  await expect(page.getByTestId('prep-steps')).toBeVisible();
  await onSurface('prep');

  await mainLink(page, '读书').click();
  await expect(page.locator('[data-page="P13"]')).toBeVisible();
  await onSurface('P13');

  await openSettings(page);
  await expect(page.getByRole('heading', { name: '账号', exact: true })).toBeVisible();
  await onSurface('P14');

  await settingsLink(page, '数据导出').click();
  await expect(page.getByRole('heading', { name: '数据导出', exact: true })).toBeVisible();
  await onSurface('settings-export');

  await settingsLink(page, '协议与隐私').click();
  await expect(page.getByRole('heading', { name: '协议与隐私', exact: true })).toBeVisible();
  await onSurface('settings-legal');

  await settingsLink(page, '关于老己').click();
  await expect(page.getByRole('heading', { name: '关于老己', exact: true })).toBeVisible();
  await onSurface('settings-about');
}

test('AC-G-1 主导航没有可用的模拟面试、面试复盘、面试辅助，也没有 PDF 导出、复习、社交入口', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const net = watch(page);
  await walk(page, async (where) => {
    await assertNoScopeHits(page, where);
    if (where === 'prep') await assertGreySteps(page);
  });
  expect(net.wechat).toEqual([]);
});

test('AC-G-2 五处成就卡只有静态即将开放，没有数字、等级或进度，全程不请求成就接口', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const net = watch(page);
  await walk(page, async (where) => {
    if (where === 'P04' || where === 'P05' || where === 'P06' || where === 'P08') {
      await assertSoon(page, '知识园丁', where);
    }
    if (where === 'P14') await assertSoon(page, '成就墙', where);
  });
  expect(net.achievement).toEqual([]);
});
