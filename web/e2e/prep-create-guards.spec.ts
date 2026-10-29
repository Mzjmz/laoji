/**
 * T49-01：岗位卡建卡校验。浏览器 MSW，只在 Chromium 上跑。
 * AC-09-1 / AC-09-16 / AC-09-21 走现有 mock。
 * AC-09-36 不改 fe-a-prep。MSW 在 service worker 里直接 respondWith，
 * page.route 看不到那些请求。这条用例把列表、单卡和建卡改写成
 * /__e2e/job-cards（没有对应 handler，worker 会放行），再由 page.route
 * 和 context.route 注入 50 张卡。context.route 才能接住 worker 自己发出的请求。
 * 登录用 e2e/helpers/login.ts。选择器用 getByRole / getByLabel，附录 F 用 data-copy-key。
 * 不加可见文案，不改 openapi。
 */
import { expect, test, type Locator, type Page, type Response, type Route } from '@playwright/test';
import { COPY } from '@/lib/generated/error-map';
import { loginOnboarded } from './helpers/login';

/** 居中对话框没有内部滚动。720 高时页脚「保存并解析」在视口外。 */
test.use({ viewport: { width: 1280, height: 2000 } });

test.skip(({ browserName }) => browserName !== 'chromium', '建卡校验 e2e 只在 Chromium 上跑');

const JD_49 = '岗'.repeat(49);
const JD_50 = '岗'.repeat(50);
const TITLE = '校验岗位';
const COMPANY = '示例公司';
const CROSS = COPY['prep.cross_border'].replace('[了解更多]', '了解更多');
const BAD_TYPE = COPY['upload.bad_type'].replace('{ext}', 'docx');
const TOO_LARGE = COPY['upload.too_large'];
const FULL = COPY['prep.job_cards_full'];
const MODEL = /\/api\/v1\/job-cards\/[^/]+\/(?:breakdown|match|retry|questions)(?:\?|$)/;

test.beforeEach(() => {
  expect(JD_49).toHaveLength(49);
  expect([...JD_50]).toHaveLength(50);
  expect(COPY['prep.jd_too_short']).toBe('JD 太短了，至少 50 个字才能分析');
  expect(BAD_TYPE).toBe('不支持 .docx 格式');
  expect(TOO_LARGE).toBe('文件不能超过 10MB');
  expect(FULL).toBe('岗位卡已满 50 张，删掉不用的卡再新建');
});

function pathOf(url: string): string {
  return new URL(url).pathname;
}

function isList(res: Response): boolean {
  return res.request().method() === 'GET' && pathOf(res.url()) === '/api/v1/job-cards';
}

function isDetail(res: Response): boolean {
  return (
    res.request().method() === 'GET' && /^\/api\/v1\/job-cards\/[^/]+$/.test(pathOf(res.url()))
  );
}

async function openPrep(page: Page) {
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '面试准备' })
    .click();
  await expect(page).toHaveURL(/\/prep$/);
  await expect(page.getByTestId('prep-app')).toBeVisible();
}

async function openNew(page: Page) {
  await page.getByTestId('new-card').click();
  const dialog = page.getByRole('dialog', { name: '新建岗位卡' });
  await expect(dialog.getByRole('textbox', { name: '岗位名' })).toBeVisible();
  return dialog;
}

async function fillCard(dialog: Locator, jd: string) {
  await dialog.getByRole('textbox', { name: '岗位名' }).fill(TITLE);
  await dialog.getByRole('textbox', { name: '公司' }).fill(COMPANY);
  await dialog.getByRole('textbox', { name: 'JD' }).fill(jd);
}

function crossBorder(dialog: Locator) {
  return dialog.locator('[data-copy-key="prep.cross_border"]');
}

function cardId(n: number): string {
  return `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
}

function summary(n: number) {
  return {
    id: cardId(n),
    phase: 'done' as const,
    title: `岗位${n}`,
    company: COMPANY,
    has_resume: false,
    analyze_status: 'none' as const,
    step_status: {
      breakdown: 'pending' as const,
      match: 'pending' as const,
      plan: 'pending' as const,
    },
    questions_status: 'none' as const,
    match_score: null,
    match_basis: null,
    confidence: null,
    progress: 0 as const,
    updated_at: '2026-10-01T00:00:00.000Z',
  };
}

function detail(n: number) {
  const row = summary(n);
  return {
    ...row,
    jd_text: JD_50,
    jd_file_id: null,
    resume_file_id: null,
    self_intro: null,
    stale: false,
    last_error: null,
    breakdown: null,
    plan: null,
    match: null,
    generic_questions: false,
    questions: null,
    redact_status: null,
    redact_fail_reason: null,
    j14_free_regen_used: false,
    created_at: row.updated_at,
  };
}

/** 50 张卡只存在于这条用例的 route，不写进 fe-a-prep。 */
async function installFullLibrary(page: Page) {
  const items = Array.from({ length: 50 }, (_, i) => summary(i + 1));
  await page.addInitScript(() => {
    const orig = window.fetch.bind(window);
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      let path = '';
      try {
        path = new URL(req.url).pathname;
      } catch {
        return orig(input, init);
      }
      const method = req.method.toUpperCase();
      const one = path.match(/^\/api\/v1\/job-cards\/([^/]+)$/);
      const list = path === '/api/v1/job-cards';
      if ((!list && !one) || (method !== 'GET' && !(method === 'POST' && list))) {
        return orig(input, init);
      }
      const op = method === 'POST' ? 'create' : one ? 'detail' : 'list';
      const id = one?.[1] ?? '';
      return orig(`/__e2e/job-cards?op=${op}&id=${encodeURIComponent(id)}`, {
        method,
        headers: req.headers,
        credentials: req.credentials,
        signal: req.signal,
      });
    };
  });
  const fulfill = async (route: Route) => {
    const url = new URL(route.request().url());
    const op = url.searchParams.get('op');
    if (route.request().method() === 'GET' && op === 'list') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ items, next_cursor: null }),
      });
      return;
    }
    if (route.request().method() === 'GET' && op === 'detail') {
      const id = url.searchParams.get('id') ?? '';
      const n = items.findIndex((item) => item.id === id) + 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(detail(n > 0 ? n : 1)),
      });
      return;
    }
    if (route.request().method() === 'POST' && op === 'create') {
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({
          code: 'LIMIT_EXCEEDED',
          message: FULL,
          details: { key: 'job_cards', limit: 50 },
          request_id: 'e2e-full',
        }),
      });
      return;
    }
    await route.fallback();
  };
  await page.context().route('**/__e2e/job-cards**', fulfill);
  await page.route('**/__e2e/job-cards**', fulfill);
}

test('AC-09-1 JD 49 字提示 prep.jd_too_short，50 字可提交，列表响应没有 jd_text', async ({
  page,
}) => {
  const posts: string[] = [];
  const lists: Promise<unknown>[] = [];
  const details: Promise<unknown>[] = [];
  page.on('request', (req) => {
    if (req.method() === 'POST' && pathOf(req.url()) === '/api/v1/job-cards') posts.push(req.url());
  });
  page.on('response', (res) => {
    if (isList(res)) lists.push(res.json());
    if (isDetail(res)) details.push(res.json());
  });
  await loginOnboarded(page);
  await openPrep(page);
  const dialog = await openNew(page);
  await fillCard(dialog, JD_49);
  await dialog.getByRole('button', { name: '保存并解析', exact: true }).click();
  const short = dialog.locator('[data-copy-key="prep.jd_too_short"]');
  await expect(short).toBeVisible();
  await expect(short).toHaveText(COPY['prep.jd_too_short']);
  await expect(dialog).toBeVisible();
  expect(posts).toEqual([]);

  await dialog.getByRole('textbox', { name: 'JD' }).fill(JD_50);
  const listed = lists.length;
  await dialog.getByRole('button', { name: '保存并解析', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(posts).toHaveLength(1);
  await expect(page.getByText(`面试准备 · ${TITLE}`)).toBeVisible();

  let listRaw = '';
  await expect
    .poll(async () => {
      const pending = lists[lists.length - 1];
      if (!pending || lists.length <= listed) return '';
      listRaw = JSON.stringify(await pending);
      return listRaw;
    })
    .toContain(TITLE);
  expect(listRaw).not.toContain('jd_text');
  expect(listRaw).not.toContain(JD_50);
  const listBody = JSON.parse(listRaw) as { items?: { title?: string }[] };
  expect(listBody.items?.some((item) => item.title === TITLE)).toBe(true);

  await expect
    .poll(async () => {
      const pending = details[details.length - 1];
      if (!pending) return '';
      const body = (await pending) as { jd_text?: string };
      return body.jd_text ?? '';
    })
    .toBe(JD_50);
});

test('AC-09-16 简历 .docx 提示 upload.bad_type，12MB 提示 upload.too_large', async ({ page }) => {
  const uploads: string[] = [];
  page.on('request', (req) => {
    if (req.method() === 'POST' && pathOf(req.url()) === '/api/v1/files') uploads.push(req.url());
  });
  await loginOnboarded(page);
  await openPrep(page);
  const dialog = await openNew(page);
  const zone = dialog.getByRole('button', { name: /上传简历/ });
  const input = zone.locator('input[type="file"]');

  await input.setInputFiles({
    name: 'cv.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: Buffer.from('PK'),
  });
  await expect(zone.locator('[data-copy-key="upload.bad_type"]')).toHaveText(BAD_TYPE);
  await expect(zone.locator('[data-copy-key="upload.too_large"]')).toHaveCount(0);

  await input.setInputFiles({
    name: 'big.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.alloc(12 * 1024 * 1024),
  });
  await expect(zone.locator('[data-copy-key="upload.too_large"]')).toHaveText(TOO_LARGE);
  await expect(zone.locator('[data-copy-key="upload.bad_type"]')).toHaveCount(0);
  expect(uploads).toEqual([]);
  await expect(dialog).toBeVisible();
});

test('AC-09-21 新建和编辑弹窗都显示 prep.cross_border', async ({ page }) => {
  await loginOnboarded(page);
  await openPrep(page);
  const created = await openNew(page);
  const createNote = crossBorder(created);
  await createNote.scrollIntoViewIfNeeded();
  await expect(createNote).toBeVisible();
  await expect(createNote).toHaveText(CROSS);
  await expect(created.getByRole('link', { name: '了解更多' })).toHaveAttribute('href', '/help');
  await fillCard(created, JD_50);
  await created.getByRole('button', { name: '保存并解析', exact: true }).click();
  await expect(created).toBeHidden();
  await expect(page.getByText(`面试准备 · ${TITLE}`)).toBeVisible();

  const row = page.getByRole('listitem').filter({ hasText: TITLE });
  await row.getByRole('button', { name: '更多操作' }).click();
  await row.getByRole('button', { name: '编辑', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '编辑岗位卡' });
  const editNote = crossBorder(editor);
  await editNote.scrollIntoViewIfNeeded();
  await expect(editNote).toBeVisible();
  await expect(editNote).toHaveText(CROSS);
  await expect(editor.getByRole('link', { name: '了解更多' })).toHaveAttribute('href', '/help');
  await expect(editor.getByRole('textbox', { name: 'JD' })).toHaveValue(JD_50);
});

test('AC-09-36 已有 50 张岗位卡提示 prep.job_cards_full，且没有模型请求', async ({ page }) => {
  const models: string[] = [];
  const creates: string[] = [];
  page.on('request', (req) => {
    if (req.method() !== 'POST') return;
    if (MODEL.test(req.url())) models.push(req.url());
    const path = pathOf(req.url());
    if (path === '/api/v1/job-cards') creates.push(req.url());
    if (path === '/__e2e/job-cards' && new URL(req.url()).searchParams.get('op') === 'create') {
      creates.push(req.url());
    }
  });
  await installFullLibrary(page);
  await loginOnboarded(page);
  await openPrep(page);
  await expect(page.getByText('我的岗位卡 50 张')).toBeVisible();

  const create = page.getByTestId('new-card');
  await create.scrollIntoViewIfNeeded();
  await expect(create).toBeDisabled();
  const full = page.locator('[data-copy-key="prep.job_cards_full"]');
  await full.scrollIntoViewIfNeeded();
  await expect(full).toBeVisible();
  await expect(full).toHaveText(FULL);
  await expect(full).toHaveAttribute('data-cell', 'J15');
  await create.click({ force: true });

  await page.getByTestId('switcher').click();
  const switcherNew = page.getByTestId('switcher-new');
  await switcherNew.scrollIntoViewIfNeeded();
  await expect(switcherNew).toBeDisabled();
  await expect(switcherNew).toHaveText('新建岗位卡');
  await switcherNew.click({ force: true });
  await expect(page.getByRole('dialog', { name: '新建岗位卡' })).toHaveCount(0);
  expect(models).toEqual([]);
  expect(creates).toEqual([]);
});
