/**
 * T50-02：脱敏失败在界面上的计次。浏览器 MSW，不改 src。
 * service worker 直接应答 /api/v1，page.route 改不到头，所以用 addInitScript 包 window.fetch，
 * 进 worker 前写 x-mock-scenario。规则在 sessionStorage。GET /quota 固定 redact_failed。
 * 直调接口用 page.evaluate(fetch)。只在 Chromium 上跑。
 * PRD v2.7.15：兜底后分析成功仍计 1 次岗位解析，重新上传不计次。只断言 key 和额度。
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { COPY } from '@/lib/generated/error-map';
import { loginOnboarded } from './helpers/login';

test.use({ viewport: { width: 1280, height: 2000 } });

const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );
const SELF = '做过离线数仓和指标口径治理';
const PHONE = '13800138000';
const RESUME_MARK = '只在简历里的原句';
const RESUME_TEXT = `${RESUME_MARK}。电话 ${PHONE}`;
const J14 = COPY['prep.resume_redact_failed'];

type Hit = { method: string; includes: string; scenario: string };
type QuotaRow = { used: number; reserved: number; remaining: number; limit: number };
type Evidence = { type?: string };
type CardBody = {
  id?: string;
  code?: string;
  redact_status?: string | null;
  has_resume?: boolean;
  analyze_status?: string;
  match?: { basis?: string | null; skills?: { evidence?: Evidence[] }[] } | null;
};
type UploadBody = {
  id?: string;
  redact_status?: string | null;
  extracted_text_len?: number;
  redacted_count?: number;
  file_deleted_at?: string | null;
  redact_fail_reason?: string | null;
  resume_text_redacted?: string | null;
};

let clockOn = false;

test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

function pathname(url: string) {
  return new URL(url).pathname;
}

async function installRoute(page: Page) {
  await page.addInitScript(() => {
    const posts: string[] = [];
    (window as unknown as { __e2eEventPosts: string[] }).__e2eEventPosts = posts;
    const orig = window.fetch.bind(window);
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.includes('/api/v1/')) return orig(input, init);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      let path = url;
      try {
        path = new URL(url, location.origin).pathname;
      } catch {
        path = url;
      }
      if (method === 'POST' && path.endsWith('/events')) {
        posts.push(typeof init?.body === 'string' ? init.body : '');
      }
      let scenario = '';
      if (method === 'GET' && path === '/api/v1/quota') scenario = 'redact_failed';
      else {
        const raw = sessionStorage.getItem('e2e-route-rules');
        const rules = raw
          ? (JSON.parse(raw) as { method: string; includes: string; scenario: string }[])
          : [];
        scenario =
          rules.find((rule) => rule.method === method && path.includes(rule.includes))?.scenario ??
          '';
      }
      if (!scenario) return orig(input, init);
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      headers.set('x-mock-scenario', scenario);
      if (input instanceof Request) return orig(new Request(input, { headers }));
      return orig(input, { ...init, headers });
    };
  });
}

async function setHits(page: Page, next: Hit[]) {
  await page.evaluate((rules) => {
    sessionStorage.setItem('e2e-route-rules', JSON.stringify(rules));
  }, next);
}

async function postedEvents(page: Page) {
  return page.evaluate(
    () => (window as unknown as { __e2eEventPosts?: string[] }).__e2eEventPosts ?? [],
  );
}

async function openPrep(page: Page) {
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '面试准备' })
    .click();
  await expect(page.getByTestId('prep-app')).toBeVisible();
  await expect(page.locator('[data-quota="jobprep_daily"]').first()).toContainText(
    '今日剩余 10/10',
  );
}

async function openNew(page: Page) {
  await page.getByRole('button', { name: '新建岗位卡' }).first().click();
  const dialog = page.getByRole('dialog', { name: '新建岗位卡' });
  await expect(dialog.getByRole('textbox', { name: '岗位名' })).toBeVisible();
  return dialog;
}

async function fillCard(dialog: Locator, title: string) {
  await dialog.getByRole('textbox', { name: '岗位名' }).fill(title);
  await dialog.getByRole('textbox', { name: '公司' }).fill('示例公司');
  await dialog.getByRole('textbox', { name: 'JD' }).fill(JD);
  await dialog.getByRole('textbox', { name: '自述' }).fill(SELF);
}

async function uploadResume(dialog: Locator, file: { name: string; text: string }) {
  await dialog
    .getByRole('button', { name: /上传简历/ })
    .locator('input[type="file"]')
    .setInputFiles({
      name: file.name,
      mimeType: 'text/plain',
      buffer: Buffer.from(file.text),
    });
}

function j14(root: Page | Locator) {
  return root.locator('[data-copy-key="prep.resume_redact_failed"]');
}

async function readQuota(page: Page): Promise<QuotaRow> {
  return page.evaluate(async () => {
    const res = await fetch('/api/v1/quota', { credentials: 'same-origin' });
    const body = (await res.json()) as {
      items?: {
        key?: string;
        used?: number;
        reserved?: number;
        remaining?: number;
        limit?: number;
      }[];
    };
    const row = body.items?.find((item) => item.key === 'jobprep_daily');
    if (!row || res.status !== 200) throw new Error(`quota ${res.status}`);
    return {
      used: row.used ?? -1,
      reserved: row.reserved ?? -1,
      remaining: row.remaining ?? -1,
      limit: row.limit ?? -1,
    };
  });
}

async function readCard(page: Page, id: string): Promise<CardBody> {
  return page.evaluate(async (cardId) => {
    const res = await fetch(`/api/v1/job-cards/${cardId}`, { credentials: 'same-origin' });
    return (await res.json()) as CardBody;
  }, id);
}

function evidenceTypes(card: CardBody) {
  return (card.match?.skills ?? []).flatMap((skill) =>
    (skill.evidence ?? []).flatMap((ev) => (ev.type ? [ev.type] : [])),
  );
}

async function openQuotaCard(page: Page) {
  if (!clockOn) {
    await page.clock.install();
    clockOn = true;
  }
  const pending = page.waitForResponse(
    (response) =>
      response.request().method() === 'GET' && pathname(response.url()) === '/api/v1/quota',
    { timeout: 20_000 },
  );
  await page.clock.fastForward(35_000);
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '设置' })
    .click();
  await pending;
  const row = page.locator('[data-quota-row="jobprep_daily"]');
  await expect(row).toBeVisible();
  return row;
}

async function expectSettled(page: Page, used: number) {
  await expect
    .poll(() => readQuota(page))
    .toEqual({ used, reserved: 0, remaining: 10 - used, limit: 10 });
  const row = await openQuotaCard(page);
  await expect(row).toHaveAttribute('data-used', String(used));
  await expect(row).toHaveAttribute('data-reserved', '0');
  await expect(row).toHaveAttribute('data-remaining', String(10 - used));
  await expect(row).toHaveAttribute('data-limit', '10');
  await expect(row).toContainText(`已用 ${used}`);
  await expect(row).toContainText('预留 0');
}

async function saveNew(page: Page, dialog: Locator) {
  const pending = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && pathname(response.url()) === '/api/v1/job-cards',
  );
  await dialog.getByRole('button', { name: '保存并解析' }).click();
  const response = await pending;
  expect(response.status()).toBe(201);
  await expect(dialog).toBeHidden();
  const body = (await response.json()) as CardBody;
  expect(body.id).toBeTruthy();
  return body;
}

async function generate(page: Page, redactFailed = false) {
  const pending = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && pathname(response.url()).endsWith('/breakdown'),
  );
  await page.getByRole('button', { name: '生成', exact: true }).click();
  const response = await pending;
  expect(response.status()).toBe(202);
  const started = (await response.json()) as CardBody;
  expect(started.code).toBeUndefined();
  if (redactFailed) expect(started.redact_status).toBe('failed');
  await expect(page.getByText('已完成', { exact: true })).toBeVisible({ timeout: 30_000 });
  return started;
}

test.beforeEach(async ({ page }) => {
  clockOn = false;
  await installRoute(page);
  await loginOnboarded(page);
  await openPrep(page);
});

test('AC-09-27 兜底命中显示 J14，分析成功计 1 次，重新上传不计次', async ({ page }) => {
  test.setTimeout(90_000);
  const dialog = await openNew(page);
  await fillCard(dialog, '兜底解析');
  await uploadResume(dialog, { name: 'cv.txt', text: RESUME_TEXT });
  await expect(dialog.getByText('cv.txt · 已去除个人信息')).toBeVisible();
  const created = await saveNew(page, dialog);
  expect(await readQuota(page)).toEqual({ used: 0, reserved: 0, remaining: 10, limit: 10 });
  await setHits(page, [{ method: 'POST', includes: '/breakdown', scenario: 'redact_failed' }]);
  const started = await generate(page, true);
  await setHits(page, []);
  expect(started.id).toBe(created.id);
  const cell = page.locator('[data-cell="J14"][data-copy-key="prep.resume_redact_failed"]');
  await expect(cell).toBeVisible();
  await expect(cell).toHaveText(J14);
  await expect(page.getByTestId('prep-stage')).not.toContainText(PHONE);
  await expect(page.getByTestId('prep-stage')).not.toContainText(RESUME_MARK);
  expect(
    (await postedEvents(page)).some((body) => body.includes(PHONE) || body.includes(RESUME_MARK)),
  ).toBe(false);
  await expectSettled(page, 1);

  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '面试准备' })
    .click();
  await expect(page.getByTestId('prep-app')).toBeVisible();
  await page.getByRole('button', { name: '更多操作' }).click();
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '编辑岗位卡' });
  await uploadResume(editor, { name: 'clean.txt', text: '补充一段没有联系方式的项目经历' });
  await expect(editor.getByText('clean.txt · 已去除个人信息')).toBeVisible();
  await editor.getByRole('button', { name: '保存', exact: true }).click();
  await expect(editor).toBeHidden();
  await expectSettled(page, 1);
});

test('AC-09-32 redact_status=failed 按无简历出结果并计 1 次', async ({ page }) => {
  test.setTimeout(90_000);
  const dialog = await openNew(page);
  await fillCard(dialog, '失败状态解析');
  await setHits(page, [{ method: 'POST', includes: '/files', scenario: 'redact_failed' }]);
  await uploadResume(dialog, { name: 'failed.txt', text: RESUME_TEXT });
  await expect(j14(dialog)).toBeVisible();
  await expect(j14(dialog)).toHaveText(J14);
  await setHits(page, []);
  const created = await saveNew(page, dialog);
  expect(created.has_resume).toBe(false);
  await generate(page);
  const done = await readCard(page, created.id!);
  expect(done.analyze_status).toBe('ready');
  expect(done.match?.basis).not.toBe('resume');
  expect(evidenceTypes(done)).not.toContain('resume');
  expect(JSON.stringify(done)).not.toContain(PHONE);

  await page.getByRole('link', { name: '1c 简历匹配度' }).click();
  await expect(page).toHaveURL(/\/prep\/match$/);
  const noResume = page.locator('[data-copy-key="prep.match_no_resume"]');
  await expect(noResume).toBeVisible();
  await expect(noResume).toHaveText(COPY['prep.match_no_resume']);
  const chips = page.getByTestId('evidence');
  const chipCount = await chips.count();
  expect(chipCount).toBeGreaterThan(0);
  for (let i = 0; i < chipCount; i += 1) {
    await expect(chips.nth(i)).not.toHaveText(/^简历/);
  }
  await expect(page.getByTestId('match-panel')).not.toContainText(PHONE);
  await expectSettled(page, 1);
});

test('AC-G-16 兜底命中的结果不含简历来源证据，并计 1 次', async ({ page }) => {
  test.setTimeout(90_000);
  const dialog = await openNew(page);
  await fillCard(dialog, '兜底证据');
  await uploadResume(dialog, { name: 'cv.txt', text: RESUME_TEXT });
  await expect(dialog.getByText('cv.txt · 已去除个人信息')).toBeVisible();
  const created = await saveNew(page, dialog);

  await setHits(page, [{ method: 'POST', includes: '/breakdown', scenario: 'redact_failed' }]);
  await generate(page, true);
  await setHits(page, []);
  const done = await readCard(page, created.id!);
  expect(done.analyze_status).toBe('ready');
  expect(done.redact_status).toBe('failed');
  expect(done.has_resume).toBe(false);
  expect(done.match?.basis).not.toBe('resume');
  expect(evidenceTypes(done)).not.toContain('resume');
  expect(JSON.stringify(done)).not.toContain(PHONE);
  expect(JSON.stringify(done)).not.toContain(RESUME_MARK);
  await page.getByRole('link', { name: '1c 简历匹配度' }).click();
  await expect(page.getByTestId('match-panel')).toBeVisible();
  const chips = page.getByTestId('evidence');
  const chipCount = await chips.count();
  expect(chipCount).toBeGreaterThan(0);
  for (let i = 0; i < chipCount; i += 1) {
    await expect(chips.nth(i)).not.toHaveText(/^简历/);
    await expect(chips.nth(i)).not.toContainText(PHONE);
    await expect(chips.nth(i)).not.toContainText(RESUME_MARK);
  }
  await expect(page.getByTestId('prep-stage')).not.toContainText(PHONE);
  expect(
    (await postedEvents(page)).some((body) => body.includes(PHONE) || body.includes(RESUME_MARK)),
  ).toBe(false);
  await expectSettled(page, 1);
});

test('AC-G-17 上传即失败且无快照，分析仍计 1 次', async ({ page }) => {
  test.setTimeout(90_000);
  const dialog = await openNew(page);
  await fillCard(dialog, '无快照解析');
  await setHits(page, [{ method: 'POST', includes: '/files', scenario: 'redact_failed' }]);
  const uploaded = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && pathname(response.url()) === '/api/v1/files',
  );
  await uploadResume(dialog, { name: 'nosnap.txt', text: RESUME_TEXT });
  const upload = await uploaded;
  expect(upload.status()).toBe(201);
  const file = (await upload.json()) as UploadBody;
  expect(file.redact_status).toBe('failed');
  expect(file.redact_fail_reason).toBe('strong_rule_hit');
  expect(file.extracted_text_len).toBe(0);
  expect(file.redacted_count).toBe(0);
  expect(file.file_deleted_at).toBeTruthy();
  expect(file.resume_text_redacted ?? null).toBeNull();
  expect(JSON.stringify(file)).not.toContain(PHONE);
  expect(JSON.stringify(file)).not.toContain(RESUME_MARK);
  await expect(j14(dialog)).toHaveText(J14);
  await setHits(page, []);
  const listed = await page.evaluate(async () => {
    const res = await fetch('/api/v1/files?purpose=resume', { credentials: 'same-origin' });
    return (await res.json()) as { items?: { id?: string }[] };
  });
  expect(listed.items?.some((item) => item.id === file.id)).toBe(false);
  expect(await readQuota(page)).toEqual({ used: 0, reserved: 0, remaining: 10, limit: 10 });
  const created = await saveNew(page, dialog);
  expect(created.has_resume).toBe(false);
  await generate(page);
  const done = await readCard(page, created.id!);
  expect(done.analyze_status).toBe('ready');
  expect(done.match?.basis).not.toBe('resume');
  expect(JSON.stringify(done)).not.toContain(PHONE);
  await expectSettled(page, 1);
});
