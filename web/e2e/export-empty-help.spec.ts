/**
 * T47-09：导出空库，以及帮助页两个入口。只在 Chromium 上跑。
 * AC-14-3：没有条目时导出按钮置灰，提示附录 F export.empty。不覆盖进行中、过期、配额。
 * AC-16-9：登录页页脚「帮助」和上传弹窗「了解更多」打开简历隐私正文。
 * 两个入口的 href 是 /help。/help/resume-privacy 渲染同一篇 ResumePrivacyView，这里不重复无障碍检查。
 * 6 问齐全。24 小时与 prep.upload_hint 一致，7 天整句是 ppt.link_expired，第 3 问与 J14 的处理结果一致。
 * 空库只给 GET /entries 加 x-mock-scenario=export_empty。
 */
import { expect, test, type Page } from '@playwright/test';
import { COPY } from '@/lib/generated/error-map';
import { parseResumePrivacyMarkdown, RESUME_PRIVACY_MARKDOWN } from '@/content/help/resume-privacy';
import { loginOnboarded } from './helpers/login';
import { openSettings } from './helpers/shell';

/** 居中对话框没有内部滚动。矮视口里「了解更多」在框外，点不到。 */
test.use({ viewport: { width: 1280, height: 2000 } });
test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

const doc = parseResumePrivacyMarkdown(RESUME_PRIVACY_MARKDOWN);
/** 附录 F prep.resume_redact_failed（J14）和帮助页第 3 问共用的处理结果。 */
const J14_SHARED = [
  '「没有简历」',
  '重新上传',
  '上传不扣次数',
  '免费重新生成一次',
  '1 次',
] as const;

type ArmRule = { urlIncludes: string; method: string; headers: Record<string, string> };

async function installFetchArm(page: Page) {
  await page.addInitScript(() => {
    const w = window as Window & { __laojiArm?: ArmRule[] };
    w.__laojiArm = [];
    const orig = window.fetch.bind(window);
    window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const hit = (w.__laojiArm ?? []).find(
        (rule) => url.includes(rule.urlIncludes) && method === rule.method.toUpperCase(),
      );
      if (!hit) return orig(input, init);
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      for (const [key, value] of Object.entries(hit.headers)) headers.set(key, value);
      if (input instanceof Request) return orig(new Request(input, { headers }));
      return orig(input, { ...init, headers });
    }) as typeof window.fetch;
  });
}

async function arm(page: Page, rules: ArmRule[]) {
  await page.evaluate((next) => {
    (window as Window & { __laojiArm?: ArmRule[] }).__laojiArm = next;
  }, rules);
}

function section(page: Page, question: string) {
  return page.locator('section').filter({
    has: page.getByRole('heading', { level: 2, name: question, exact: true }),
  });
}

/** 打开后的正文：6 问，以及 24 小时 / 30 天 / 7 天与 J14、ppt.link_expired 的口径。 */
async function expectResumePrivacy(page: Page) {
  expect(doc.qa).toHaveLength(6);
  await expect(page).toHaveURL(/\/help$/);
  await expect(page.locator('#help-title')).toHaveCount(1);
  await expect(page.getByRole('heading', { level: 1, name: doc.title })).toBeVisible();
  const headings = page.getByRole('heading', { level: 2 });
  await expect(headings).toHaveCount(6);
  await expect(headings).toHaveText(doc.qa.map((item) => item.question));
  for (const item of doc.qa) {
    await expect(section(page, item.question).locator('p')).toHaveText(item.answer);
  }

  const hour = COPY['prep.upload_hint'].match(/24 小时/)?.[0];
  const days7 = COPY['ppt.link_expired'].match(/7 天/)?.[0];
  expect(hour).toBe('24 小时');
  expect(days7).toBe('7 天');
  expect(COPY['prep.upload_hint']).toContain('最多保留 24 小时');
  await expect(section(page, doc.qa[0]!.question)).toContainText('最多保留 24 小时');

  const redact = section(page, doc.qa[2]!.question);
  for (const phrase of J14_SHARED) {
    expect(COPY['prep.resume_redact_failed'], phrase).toContain(phrase);
    await expect(redact, phrase).toContainText(phrase);
  }

  const ppt = section(page, doc.qa[4]!.question);
  await expect(ppt).toContainText('文件保留 30 天');
  await expect(ppt).toContainText('30 天');
  await expect(ppt).toContainText(COPY['ppt.link_expired']);
}

test('AC-14-3 没有条目时导出按钮置灰，提示 export.empty', async ({ page }) => {
  await installFetchArm(page);
  await loginOnboarded(page);
  await arm(page, [
    {
      urlIncludes: '/api/v1/entries',
      method: 'GET',
      headers: { 'x-mock-scenario': 'export_empty' },
    },
  ]);

  await openSettings(page);
  await expect(page.getByRole('heading', { name: '账号' })).toBeVisible();
  const listed = page.waitForResponse(
    (response) =>
      response.request().method() === 'GET' &&
      new URL(response.url()).pathname === '/api/v1/entries' &&
      response.request().headers()['x-mock-scenario'] === 'export_empty',
  );
  await page.getByRole('link', { name: '数据导出' }).click();
  const res = await listed;
  expect(res.status()).toBe(200);
  expect(await res.json()).toEqual({ items: [], next_cursor: null });

  const panel = page.getByRole('region', { name: '数据导出' });
  await expect(panel.getByRole('heading', { name: '数据导出' })).toBeVisible();
  const note = panel.locator('[data-copy-key="export.empty"]');
  await expect(note).toBeVisible();
  await expect(note).toHaveText(COPY['export.empty']);
  const button = panel.getByRole('button', { name: '导出' });
  await expect(button).toBeDisabled();
  await expect(panel.getByRole('status')).toHaveText('');
  await expect(panel.getByRole('link', { name: '下载' })).toHaveCount(0);

  const exportPost = page
    .waitForRequest(
      (req) => req.method() === 'POST' && new URL(req.url()).pathname === '/api/v1/exports',
      { timeout: 1_000 },
    )
    .then(
      () => true,
      () => false,
    );
  await button.click({ force: true });
  expect(await exportPost).toBe(false);
});

test('AC-16-9 登录页页脚「帮助」打开简历隐私页，6 问与关键数字齐全', async ({ page }) => {
  await page.goto('/login');
  const help = page.locator('footer').getByRole('link', { name: '帮助', exact: true });
  await expect(help).toBeVisible();
  await expect(help).toHaveAttribute('href', '/help');
  await help.click();
  await expectResumePrivacy(page);
});

test('AC-16-9 上传弹窗「了解更多」打开简历隐私页，24 小时与上传提示一致', async ({ page }) => {
  await loginOnboarded(page);
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '面试准备' })
    .click();
  await expect(page.getByTestId('prep-app')).toBeVisible();
  await page.getByTestId('empty-new').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: '新建岗位卡' })).toBeVisible();
  const hint = dialog.locator('[data-copy-key="prep.upload_hint"]');
  await expect(hint).toContainText(COPY['prep.upload_hint']);
  await expect(hint).toContainText('最多保留 24 小时');

  const more = dialog.getByRole('link', { name: '了解更多', exact: true });
  await expect(more).toHaveAttribute('href', '/help');
  await more.click();
  await expectResumePrivacy(page);
});
