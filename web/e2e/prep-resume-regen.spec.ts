/**
 * T49-05：重传、重新生成与删卡。浏览器 MSW，只在 Chromium 上跑。
 * 不改 src/mocks/fe-a-prep.ts，也不重复 prep-resume.spec 的解析中、解析失败、扫描件和删简历。
 * 场景用页面 fetch 带上已有请求头：resume-upload-off、step2_fail。
 * 登录用 e2e/helpers/login.ts。选择器跟 prep-cards / prep-resume：getByRole，附录 F 用 data-copy-key。
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { COPY } from '@/lib/generated/error-map';
import { loginOnboarded } from './helpers/login';

/** 居中对话框没有内部滚动。720 高时页脚「保存并解析」在视口外。 */
test.use({ viewport: { width: 1280, height: 2000 } });

const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );
const SUMMARY = '这个岗位要做离线数仓、任务开发和指标口径。';
const RESUME = { name: 'cv.txt', mimeType: 'text/plain', buffer: Buffer.from('熟悉 Hive SQL') };
const NEXT_RESUME = {
  name: 'next.txt',
  mimeType: 'text/plain',
  buffer: Buffer.from('熟悉 Spark 离线开发与指标口径'),
};

test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

type ResumeFile = { name: string; mimeType: string; buffer: Buffer };
type Jobprep = { used: number; reserved: number };
type CardSnap = {
  status: number;
  phase: string | null;
  analyze_status: string | null;
  notice: string | null;
  resume_file_id: string | null;
  code: string | null;
};

function installFetch(page: Page, feature = '') {
  return page.addInitScript((flag: string) => {
    if (flag) sessionStorage.setItem('e2e-mock-feature', flag);
    const orig = window.fetch.bind(window);
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.includes('/api/v1/')) return orig(input, init);
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      const scenario = sessionStorage.getItem('e2e-mock-scenario');
      const feat = sessionStorage.getItem('e2e-mock-feature');
      if (scenario) headers.set('x-mock-scenario', scenario);
      if (feat) headers.set('x-mock-feature', feat);
      if (input instanceof Request) return orig(new Request(input, { headers }));
      return orig(input, { ...init, headers });
    };
  }, feature);
}

async function setScenario(page: Page, scenario: string | null) {
  await page.evaluate((next) => {
    if (next) sessionStorage.setItem('e2e-mock-scenario', next);
    else sessionStorage.removeItem('e2e-mock-scenario');
  }, scenario);
}

async function openPrep(page: Page) {
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '面试准备' })
    .click();
  await expect(page).toHaveURL(/\/prep$/);
  await expect(page.getByRole('button', { name: '新建岗位卡' }).first()).toBeVisible();
}

async function jobprep(page: Page): Promise<Jobprep> {
  return page.evaluate(async () => {
    const res = await fetch('/api/v1/quota');
    if (!res.ok) throw new Error(`quota ${res.status}`);
    const body = (await res.json()) as {
      items?: { key?: string; used?: number; reserved?: number }[];
    };
    const row = body.items?.find((item) => item.key === 'jobprep_daily');
    if (row?.used == null || row.reserved == null) throw new Error('jobprep missing');
    return { used: row.used, reserved: row.reserved };
  });
}

async function cardSnap(page: Page, id: string): Promise<CardSnap> {
  return page.evaluate(async (cardId) => {
    const res = await fetch(`/api/v1/job-cards/${cardId}`);
    const body = (await res.json()) as {
      phase?: string;
      analyze_status?: string;
      notice?: string | null;
      resume_file_id?: string | null;
      code?: string;
    };
    return {
      status: res.status,
      phase: body.phase ?? null,
      analyze_status: body.analyze_status ?? null,
      notice: body.notice ?? null,
      resume_file_id: body.resume_file_id ?? null,
      code: body.code ?? null,
    };
  }, id);
}

function listCard(page: Page, title: string, company: string, hasResume: boolean) {
  const mark = hasResume ? '有简历' : '无简历';
  return page.getByRole('button', { name: new RegExp(`${title}\\s+${company} · ${mark}`) });
}

async function uploadIn(dialog: Locator, file: ResumeFile) {
  await dialog
    .getByRole('button', { name: /上传简历/ })
    .locator('input[type="file"]')
    .setInputFiles(file);
}

async function createCard(
  page: Page,
  title: string,
  company: string,
  file?: ResumeFile,
): Promise<{ id: string; resume_file_id: string | null }> {
  await page.getByRole('button', { name: '新建岗位卡' }).first().click();
  const dialog = page.getByRole('dialog', { name: '新建岗位卡' });
  await dialog.getByRole('textbox', { name: '岗位名' }).fill(title);
  await dialog.getByRole('textbox', { name: '公司' }).fill(company);
  await dialog.getByRole('textbox', { name: 'JD' }).fill(JD);
  if (file) {
    await uploadIn(dialog, file);
    await expect(dialog.getByText(`${file.name} · 已去除个人信息`)).toBeVisible();
  }
  const pending = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/v1/job-cards',
  );
  await dialog.getByRole('button', { name: '保存并解析', exact: true }).click();
  const saved = await pending;
  expect(saved.status()).toBe(201);
  const body = (await saved.json()) as { id?: string; resume_file_id?: string | null };
  if (!body.id) throw new Error('create missing id');
  await expect(dialog).toBeHidden();
  await expect(page.getByText(`面试准备 · ${title}`)).toBeVisible();
  return { id: body.id, resume_file_id: body.resume_file_id ?? null };
}

async function openEditor(page: Page, title: string) {
  const row = page.getByRole('listitem').filter({ hasText: title });
  await row.getByRole('button', { name: '更多操作' }).click();
  await row.getByRole('button', { name: '编辑', exact: true }).click();
  return page.getByRole('dialog', { name: '编辑岗位卡' });
}

test('AC-09-37 resume_upload_enabled=false 时简历字段不显示，直调上传 403', async ({ page }) => {
  await installFetch(page, 'resume-upload-off');
  await loginOnboarded(page);
  await openPrep(page);
  await page.getByRole('button', { name: '新建岗位卡' }).first().click();
  const dialog = page.getByRole('dialog', { name: '新建岗位卡' });
  await expect(dialog.locator('[data-copy-key="prep.resume_upload_disabled"]')).toHaveText(
    COPY['prep.resume_upload_disabled'],
  );
  await expect(dialog.getByRole('button', { name: /上传简历/ })).toHaveCount(0);
  await expect(dialog.getByRole('combobox', { name: '已有简历' })).toHaveCount(0);
  await expect(dialog.getByText('简历附件')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: /上传 JD/ })).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: 'JD' })).toBeVisible();

  const uploaded = await page.evaluate(async () => {
    const fd = new FormData();
    fd.set('purpose', 'resume');
    fd.set('file', new File(['熟悉 Hive SQL'], 'cv.txt', { type: 'text/plain' }));
    const res = await fetch('/api/v1/files', { method: 'POST', body: fd });
    const body = (await res.json()) as { code?: string; request_id?: string };
    return { status: res.status, code: body.code ?? '', request_id: body.request_id ?? '' };
  });
  expect(uploaded.status).toBe(403);
  expect(uploaded.code).toBe('RESUME_UPLOAD_DISABLED');
  expect(uploaded.request_id.length).toBeGreaterThan(0);
  await expect(dialog.getByRole('combobox', { name: '已有简历' })).toHaveCount(0);
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(dialog).toBeHidden();
});

test('AC-09-39 ··· 删卡经 J18 确认后，列表和详情都消失', async ({ page }) => {
  test.setTimeout(90_000);
  await installFetch(page);
  await loginOnboarded(page);
  await openPrep(page);

  const older = await createCard(page, '数仓开发', '甲公司', RESUME);
  await page.getByRole('button', { name: '生成', exact: true }).click();
  await expect(page.getByText('已完成', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(SUMMARY)).toBeVisible();
  const charged = await jobprep(page);
  expect(charged.used).toBe(1);

  await createCard(page, '指标治理', '乙公司');
  await expect(page.getByText('我的岗位卡 2 张')).toBeVisible();
  await listCard(page, '数仓开发', '甲公司', true).click();
  await expect(page.getByText('面试准备 · 数仓开发')).toBeVisible();
  await expect(page.getByText(SUMMARY)).toBeVisible();

  const row = page.getByRole('listitem').filter({ hasText: '数仓开发' });
  const more = row.getByRole('button', { name: '更多操作' });
  await expect(more).toHaveText('···');
  await more.click();
  await row.getByRole('button', { name: '删除', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: '删除「数仓开发」岗位卡？' });
  await expect(confirm.locator('[data-cell="J18"]')).toHaveAttribute(
    'data-copy-key',
    'prep.delete_card_confirm',
  );
  await expect(confirm.locator('[data-copy-key="prep.delete_card_confirm"]')).toHaveText(
    COPY['prep.delete_card_confirm'],
  );
  await confirm.getByRole('button', { name: '取消' }).click();
  await expect(confirm).toBeHidden();
  await expect(listCard(page, '数仓开发', '甲公司', true)).toBeVisible();
  await expect(page.getByText(SUMMARY)).toBeVisible();

  await more.click();
  await row.getByRole('button', { name: '删除', exact: true }).click();
  await page
    .getByRole('dialog', { name: '删除「数仓开发」岗位卡？' })
    .getByRole('button', { name: '确认删除' })
    .click();
  const toast = page.locator('[data-copy-key="prep.card_deleted"]');
  await expect(toast).toBeVisible();
  await expect(toast).toHaveText(COPY['prep.card_deleted']);
  await expect(page.getByText('我的岗位卡 1 张')).toBeVisible();
  await expect(listCard(page, '数仓开发', '甲公司', true)).toHaveCount(0);
  await expect(page.getByText('面试准备 · 数仓开发')).toHaveCount(0);
  await expect(page.getByText(SUMMARY)).toHaveCount(0);
  await expect(page.getByText('已完成', { exact: true })).toHaveCount(0);
  await expect(page.getByText('面试准备 · 指标治理')).toBeVisible();
  await expect(listCard(page, '指标治理', '乙公司', false)).toBeVisible();

  const gone = await cardSnap(page, older.id);
  expect(gone.status).toBe(404);
  expect(gone.code).toBe('NOT_FOUND');
  const stillCharged = await jobprep(page);
  expect(stillCharged.used).toBe(charged.used);
  expect(stillCharged.reserved).toBe(0);

  await page.getByRole('button', { name: '新建岗位卡' }).first().click();
  const newer = page.getByRole('dialog', { name: '新建岗位卡' });
  await expect(newer.getByRole('combobox', { name: '已有简历' }).locator('option')).toHaveText([
    '不选简历',
    RESUME.name,
  ]);
  const library = await page.evaluate(async () => {
    const res = await fetch('/api/v1/files?purpose=resume');
    const body = (await res.json()) as { items?: { filename?: string }[] };
    return (body.items ?? []).map((item) => item.filename ?? '');
  });
  expect(library).toContain(RESUME.name);
  await newer.getByRole('button', { name: '取消' }).click();
  await expect(newer).toBeHidden();

  const rest = page.getByRole('listitem').filter({ hasText: '指标治理' });
  await rest.getByRole('button', { name: '更多操作' }).click();
  await rest.getByRole('button', { name: '删除', exact: true }).click();
  await page
    .getByRole('dialog', { name: '删除「指标治理」岗位卡？' })
    .getByRole('button', { name: '确认删除' })
    .click();
  await expect(page.getByTestId('empty-cards')).toBeVisible();
  await expect(page.locator('[data-cell="S30"] [data-copy-key="prep.no_card"]')).toHaveText(
    COPY['prep.no_card'],
  );
  await expect(page.getByText('面试准备 · 指标治理')).toHaveCount(0);
  await expect(page.getByTestId('card-list').getByRole('listitem')).toHaveCount(0);
  await expect(page.getByText('我的岗位卡 0 张')).toBeVisible();
  const after = await jobprep(page);
  expect(after.used).toBe(charged.used);
});

test('AC-09-41 重传显示 prep.resume_updated，不自动重跑，重新生成计 1 次', async ({ page }) => {
  test.setTimeout(120_000);
  await installFetch(page);
  await loginOnboarded(page);
  await openPrep(page);

  const created = await createCard(page, '数仓开发', '甲公司', RESUME);
  expect(created.resume_file_id).toBeTruthy();
  await page.getByRole('button', { name: '生成', exact: true }).click();
  await expect(page.getByText('已完成', { exact: true })).toBeVisible({ timeout: 30_000 });
  const before = await jobprep(page);
  expect(before.used).toBe(1);
  expect(before.reserved).toBe(0);

  const editor = await openEditor(page, '数仓开发');
  await uploadIn(editor, NEXT_RESUME);
  const toast = page.getByRole('status').filter({ hasText: COPY['prep.resume_updated'] });
  await expect(toast).toBeVisible();
  await expect(toast).toHaveAttribute('data-copy-key', 'prep.resume_updated');
  await expect(toast).toHaveText(COPY['prep.resume_updated']);
  await page.waitForTimeout(2000);
  await expect(page.locator('[data-copy-key="prep.generating"]')).toHaveCount(0);
  await expect(page.getByText('已完成', { exact: true })).toBeVisible();
  const held = await cardSnap(page, created.id);
  expect(held.status).toBe(200);
  expect(held.phase).toBe('done');
  expect(held.analyze_status).toBe('ready');
  expect(held.notice).toBeNull();
  expect(held.resume_file_id).toBe(created.resume_file_id);
  const during = await jobprep(page);
  expect(during).toEqual(before);

  await editor.getByRole('button', { name: '保存', exact: true }).click();
  await expect(editor).toBeHidden();
  const note = page.locator('[data-cell="J19a"][data-copy-key="prep.resume_updated"]');
  await expect(note).toBeVisible();
  await expect(note).toHaveText(COPY['prep.resume_updated']);
  await expect(page.locator('[data-copy-key="prep.generating"]')).toHaveCount(0);
  await expect(page.getByText('已完成', { exact: true })).toBeVisible();
  const quiet = await jobprep(page);
  expect(quiet).toEqual(before);

  const pending = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /\/api\/v1\/job-cards\/[^/]+\/breakdown$/.test(new URL(response.url()).pathname),
  );
  await page.getByRole('button', { name: '重新生成', exact: true }).click();
  expect((await pending).status()).toBe(202);
  await expect(page.locator('[data-copy-key="prep.generating"]')).toBeVisible();
  await expect(page.getByText('已完成', { exact: true })).toBeVisible({ timeout: 30_000 });
  const after = await jobprep(page);
  expect(after.used).toBe(before.used + 1);
  expect(after.reserved).toBe(0);
});

test('AC-09-53 partial 卡点重新生成弹出 J25 prep.regenerate_confirm', async ({ page }) => {
  test.setTimeout(90_000);
  await installFetch(page);
  await loginOnboarded(page);
  await openPrep(page);
  await createCard(page, '数仓开发', '甲公司');
  await setScenario(page, 'step2_fail');
  await page.getByRole('button', { name: '生成', exact: true }).click();
  await expect(page.locator('[data-copy-key="prep.step_failed"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('0%', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '重试此步' })).toBeVisible();
  const before = await jobprep(page);
  expect(before.used).toBe(0);
  expect(before.reserved).toBe(1);

  await page.getByRole('button', { name: '重新生成', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '重新生成这张卡？' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[data-cell="J25"]')).toHaveAttribute(
    'data-copy-key',
    'prep.regenerate_confirm',
  );
  await expect(dialog.locator('[data-copy-key="prep.regenerate_confirm"]')).toHaveText(
    COPY['prep.regenerate_confirm'],
  );
  await expect(dialog.getByRole('img', { name: '小己' })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: '取消' })).toBeVisible();
  await expect(page.locator('[data-copy-key="prep.generating"]')).toHaveCount(0);

  const pending = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /\/api\/v1\/job-cards\/[^/]+\/breakdown$/.test(new URL(response.url()).pathname),
  );
  await dialog.getByRole('button', { name: '确认重新生成' }).click();
  const started = await pending;
  expect(started.status()).toBe(202);
  await expect(dialog).toBeHidden();
  await expect(page.locator('[data-copy-key="prep.generating"]')).toBeVisible();
  await expect(page.locator('[data-copy-key="prep.step_failed"]')).toBeVisible({ timeout: 30_000 });
  const after = await jobprep(page);
  expect(after.used).toBe(before.used);
  expect(after.reserved).toBe(before.reserved);
  await expect(page.getByTestId('quota-left')).toHaveText('岗位解析今日剩 9/10');
});
