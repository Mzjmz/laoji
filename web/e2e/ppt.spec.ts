/**
 * T39-04：读书页 PPT。选模板、建项目、生成大纲、编辑、生成、下载 .pptx。
 * 浏览器 MSW（playwright.config.ts）。登录步骤内联，等 T39-01 的 helper 合入后再改用。
 */
import {
  expect,
  test,
  type Download,
  type Page,
  type Request,
  type Response,
} from '@playwright/test';

const OTP = '123456';
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const STEPS = ['scope', 'outline', 'template', 'generate'] as const;

test.use({ viewport: { width: 1440, height: 900 } });

function panel(page: Page) {
  return page.getByTestId('ppt-panel');
}

async function sendCode(page: Page, email: string) {
  await page.goto('/login');
  await expect(page.getByTestId('email-login')).toBeVisible();
  await page.getByTestId('terms').check();
  await page.getByTestId('email-login').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByTestId('email').fill(email);
  const send = dialog.getByTestId('send-code');
  await expect(send).toHaveText('获取验证码');
  await send.click();
  await expect(send).toHaveText(/\d+s 后重发/);
  return dialog;
}

async function verify(page: Page, email: string): Promise<Response> {
  const dialog = await sendCode(page, email);
  const pending = page.waitForResponse(
    (r) => r.url().includes('/api/v1/auth/verify') && r.request().method() === 'POST',
  );
  await dialog.getByTestId('code').fill(OTP);
  await dialog.getByTestId('submit').click();
  return pending;
}

async function loginOld(page: Page) {
  const res = await verify(page, 'old@example.com');
  expect(res.ok()).toBe(true);
  await expect(page.locator('[data-page="P04"]')).toBeVisible();
}

async function openReading(page: Page) {
  await page.getByRole('link', { name: '读书' }).click();
  await expect(page.locator('[data-page="P13"]')).toBeVisible();
  const named = page.getByRole('button', { name: '新建读书会话', exact: true });
  if (await named.isVisible()) await named.click();
  else await page.getByRole('button', { name: '+ 新建读书会话' }).click();
  const dialog = page.getByRole('dialog', { name: '新建读书会话' });
  await dialog.getByLabel('书名').fill('虚构书稿');
  await dialog.getByRole('button', { name: '创建' }).click();
  await expect(page.getByRole('button', { name: '制作 PPT' })).toBeEnabled();
  await page.getByRole('button', { name: '制作 PPT' }).click();
  await expect(panel(page)).toHaveAttribute('data-project', /.+/, { timeout: 30_000 });
  await expect(panel(page)).toHaveAttribute('data-step', '1');
}

/** 范围 → 大纲（改标题）→ 选水墨雅致 → 停在第 4 步，尚未点「生成」。 */
async function walkToGenerate(page: Page) {
  const root = panel(page);
  await root.getByRole('button', { name: '第1章' }).click();
  await root.getByRole('button', { name: '确认范围' }).click();
  await root.getByRole('button', { name: '下一步：生成大纲' }).click();
  await root.getByRole('button', { name: '下一步：选模板' }).waitFor();
  await expect(root).toHaveAttribute('data-step', '2');
  await root.getByRole('textbox', { name: '第1页标题' }).fill('改过的标题');
  await root.getByRole('button', { name: '下一步：选模板' }).click();
  const ink = root.getByRole('radio', { name: '水墨雅致' });
  // 单选是 sr-only，点外层标签才选中。
  await ink.locator('xpath=..').click();
  await expect(ink).toBeChecked();
  await root.getByRole('button', { name: '下一步：生成' }).click();
  await expect(root).toHaveAttribute('data-step', '4');
  await expect(root.getByRole('button', { name: '生成', exact: true })).toBeEnabled();
}

type StepEvent = { name?: string; props?: { step?: string } };

function trackSteps(page: Page): string[] {
  const steps: string[] = [];
  page.on('request', (req: Request) => {
    if (req.method() !== 'POST' || !req.url().includes('/api/v1/events')) return;
    let body: { events?: StepEvent[] };
    try {
      body = req.postDataJSON() as { events?: StepEvent[] };
    } catch {
      return;
    }
    for (const event of body.events ?? []) {
      if (event.name === 'ppt_step_enter' && event.props?.step) steps.push(event.props.step);
    }
  });
  return steps;
}

function firstOrder(steps: string[]): string[] {
  const seen: string[] = [];
  for (const step of steps) if (!seen.includes(step)) seen.push(step);
  return seen;
}

async function armPpt(page: Page, mode: 'complete' | 'fail') {
  await page.setExtraHTTPHeaders({ 'x-ppt-e2e': mode });
  await page.evaluate((next) => {
    const ppt = (window as Window & { __laojiMockPpt?: { e2e: string | null } }).__laojiMockPpt;
    if (!ppt) throw new Error('ppt mock missing');
    ppt.e2e = next;
  }, mode);
}

async function acceptPptx(page: Page) {
  await page.context().route('https://example.invalid/**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: PPTX,
      headers: { 'content-disposition': 'attachment; filename="outline.pptx"' },
      body: Buffer.from([0x50, 0x4b, 0x03, 0x04]),
    });
  });
}

async function clickDownload(page: Page): Promise<Download> {
  const button = panel(page).getByRole('button', { name: '下载' });
  await expect(button).toBeVisible();
  const found = new Promise<Download>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('download timed out')), 15_000);
    const done = (download: Download) => {
      clearTimeout(timer);
      resolve(download);
    };
    page.on('download', done);
    page.on('popup', (popup) => popup.on('download', done));
  });
  await button.click();
  return found;
}

test('选模板、建项目、生成大纲、编辑后生成，下载 .pptx，四步发出 ppt_step_enter', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const steps = trackSteps(page);
  const calls: string[] = [];
  const patches: { outline?: { title?: string }[]; template_id?: string }[] = [];
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (!url.pathname.includes('/api/v1/ppt/')) return;
    calls.push(`${req.method()} ${url.pathname}`);
    if (req.method() === 'PATCH') {
      try {
        patches.push(req.postDataJSON() as (typeof patches)[number]);
      } catch {
        /* 非 JSON 的 PATCH 不计入大纲断言 */
      }
    }
  });
  await loginOld(page);
  await openReading(page);
  await walkToGenerate(page);
  await armPpt(page, 'complete');
  await acceptPptx(page);
  await panel(page).getByRole('button', { name: '生成', exact: true }).click();
  const download = await clickDownload(page);
  expect(download.suggestedFilename()).toMatch(/\.pptx$/);
  expect(
    calls.some((line) => line.startsWith('POST ') && line.endsWith('/api/v1/ppt/projects')),
  ).toBe(true);
  expect(calls.some((line) => line.includes('/outline'))).toBe(true);
  expect(calls.some((line) => line.includes('/generate'))).toBe(true);
  expect(patches.some((body) => body.outline?.[0]?.title === '改过的标题')).toBe(true);
  expect(patches.some((body) => body.template_id === 'ink_wash')).toBe(true);
  await expect.poll(() => firstOrder(steps), { timeout: 20_000 }).toEqual([...STEPS]);
});

test('generate 失败展示附录 F ppt.failed', async ({ page }) => {
  test.setTimeout(90_000);
  await loginOld(page);
  await openReading(page);
  await walkToGenerate(page);
  await armPpt(page, 'fail');
  await panel(page).getByRole('button', { name: '生成', exact: true }).click();
  const alert = panel(page).getByRole('alert');
  await expect(alert).toHaveAttribute('data-copy-key', 'ppt.failed');
  await expect(alert).toHaveText('生成失败，已退回次数');
});
