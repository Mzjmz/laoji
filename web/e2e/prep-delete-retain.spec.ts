/**
 * T50-06：AC-09-47 删卡与删简历的数据保留。浏览器 MSW，Chromium。
 * 直调用 page.evaluate(fetch)。删除和重新生成带 msw/passthrough，由 route 注入失败。
 */
import { expect, test, type Page, type Route } from '@playwright/test';
import { loginOnboarded } from './helpers/login';

test.skip(({ browserName }) => browserName !== 'chromium', '删卡保留 e2e 只在 Chromium 上跑');
/** 居中对话框没有内部滚动。720 高时页脚和「删除简历」会落到视口外。 */
test.use({ viewport: { width: 1280, height: 2000 } });

const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );
const RESUME_NAME = 'shared-cv.txt';
const RESUME_TEXT = '熟悉 Hive SQL 与 Spark 离线开发，做过指标口径治理。';
const QUOTE = '熟悉 Hive SQL';
const STRENGTH = 'Hive 与离线开发';
const WATCH = 'e2e-retain-watch';

const CARD_A = { title: '共享甲', company: '甲公司' };
const CARD_B = { title: '共享乙', company: '乙公司' };

type Watch = '' | 'file-delete' | 'regen';
type Hit = { method: string; path: string };
type MatchSnap = {
  score: number | null;
  basis: string | null;
  strengths: string[];
  quotes: string[];
};
type CardRead = {
  status: number;
  code: string | null;
  resume_file_id: string | null;
  has_resume: boolean | null;
  match: MatchSnap;
};

let watch: Watch = '';
let hits: Hit[] = [];

function pathOf(url: string) {
  return new URL(url).pathname;
}

function isFileDelete(method: string, path: string) {
  return method === 'DELETE' && /^\/api\/v1\/files\/[^/]+$/.test(path);
}

function isRegen(method: string, path: string) {
  return method === 'POST' && /^\/api\/v1\/job-cards\/[^/]+\/(?:breakdown|match|retry)$/.test(path);
}

async function guard(route: Route) {
  const method = route.request().method();
  const path = pathOf(route.request().url());
  const blockFile = watch === 'file-delete' && isFileDelete(method, path);
  const blockRegen = watch === 'regen' && isRegen(method, path);
  if (!blockFile && !blockRegen) {
    await route.fallback();
    return;
  }
  hits.push({ method, path });
  await route.fulfill({
    status: blockFile ? 500 : 409,
    contentType: 'application/json',
    body: JSON.stringify({
      code: blockFile ? 'INTERNAL_ERROR' : 'TASK_IN_PROGRESS',
      message: 'e2e retain guard',
    }),
  });
}

/** 同一份拦截挂在 page 和 context 上。worker 放行的请求只走 context。 */
async function installRoutes(page: Page) {
  const fileDelete = (url: URL) => /^\/api\/v1\/files\/[^/]+$/.test(url.pathname);
  const regen = (url: URL) =>
    /^\/api\/v1\/job-cards\/[^/]+\/(?:breakdown|match|retry)$/.test(url.pathname);
  await page.route(fileDelete, guard);
  await page.route(regen, guard);
  await page.context().route(fileDelete, guard);
  await page.context().route(regen, guard);
}

async function installFetch(page: Page) {
  await page.addInitScript((key: string) => {
    const orig = window.fetch.bind(window);
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      let path = '';
      try {
        path = new URL(raw, location.origin).pathname;
      } catch {
        return orig(input, init);
      }
      const method = String(
        init?.method ?? (input instanceof Request ? input.method : 'GET'),
      ).toUpperCase();
      const mode = sessionStorage.getItem(key);
      const fileDelete = method === 'DELETE' && /^\/api\/v1\/files\/[^/]+$/.test(path);
      const regen =
        method === 'POST' && /^\/api\/v1\/job-cards\/[^/]+\/(?:breakdown|match|retry)$/.test(path);
      const arm = (mode === 'file-delete' && fileDelete) || (mode === 'regen' && regen);
      if (!arm) return orig(input, init);
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      const accept = headers.get('accept');
      headers.set(
        'accept',
        accept ? `${accept}, msw/passthrough` : 'application/json, msw/passthrough',
      );
      if (input instanceof Request) return orig(new Request(input, { headers }));
      return orig(input, { ...init, headers });
    };
  }, WATCH);
}

async function setWatch(page: Page, next: Watch) {
  watch = next;
  hits = [];
  await page.evaluate(
    ({ key, next }) => {
      if (next) sessionStorage.setItem(key, next);
      else sessionStorage.removeItem(key);
    },
    { key: WATCH, next },
  );
}

async function openPrep(page: Page) {
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '面试准备' })
    .click();
  await expect(page).toHaveURL(/\/prep$/);
  await expect(page.getByRole('button', { name: '新建岗位卡' }).first()).toBeVisible();
}

function listCard(page: Page, title: string, company: string) {
  return page.getByRole('button', { name: new RegExp(`${title}\\s+${company} · 有简历`) });
}

async function uploadResume(page: Page, title: string, company: string) {
  await page.getByRole('button', { name: '新建岗位卡' }).first().click();
  const dialog = page.getByRole('dialog', { name: '新建岗位卡' });
  await dialog.getByRole('textbox', { name: '岗位名' }).fill(title);
  await dialog.getByRole('textbox', { name: '公司' }).fill(company);
  await dialog.getByRole('textbox', { name: 'JD' }).fill(JD);
  await dialog
    .getByRole('button', { name: /上传简历/ })
    .locator('input[type="file"]')
    .setInputFiles({
      name: RESUME_NAME,
      mimeType: 'text/plain',
      buffer: Buffer.from(RESUME_TEXT),
    });
  await expect(dialog.getByTestId('resume-field')).toContainText(`${RESUME_NAME} · 已去除个人信息`);
  const pending = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && pathOf(response.url()) === '/api/v1/job-cards',
  );
  await dialog.getByRole('button', { name: '保存并解析', exact: true }).click();
  const saved = await pending;
  expect(saved.status()).toBe(201);
  const body = (await saved.json()) as { id?: string; resume_file_id?: string | null };
  if (!body.id || !body.resume_file_id) throw new Error('create missing resume');
  await expect(dialog).toBeHidden();
  await expect(page.getByText(`面试准备 · ${title}`)).toBeVisible();
  return { id: body.id, resumeFileId: body.resume_file_id };
}

async function createSharing(page: Page, title: string, company: string, resumeFileId: string) {
  await page.getByRole('button', { name: '新建岗位卡' }).first().click();
  const dialog = page.getByRole('dialog', { name: '新建岗位卡' });
  await dialog.getByRole('textbox', { name: '岗位名' }).fill(title);
  await dialog.getByRole('textbox', { name: '公司' }).fill(company);
  await dialog.getByRole('textbox', { name: 'JD' }).fill(JD);
  const select = dialog.getByTestId('resume-field').getByRole('combobox', { name: '已有简历' });
  await expect(select.locator('option', { hasText: RESUME_NAME })).toHaveCount(1);
  await select.selectOption({ label: RESUME_NAME });
  const pending = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && pathOf(response.url()) === '/api/v1/job-cards',
  );
  await dialog.getByRole('button', { name: '保存并解析', exact: true }).click();
  const saved = await pending;
  expect(saved.status()).toBe(201);
  const body = (await saved.json()) as { id?: string; resume_file_id?: string | null };
  if (!body.id) throw new Error('create missing id');
  expect(body.resume_file_id).toBe(resumeFileId);
  await expect(dialog).toBeHidden();
  await expect(page.getByText(`面试准备 · ${title}`)).toBeVisible();
  return body.id;
}

async function sharedPair(page: Page) {
  const first = await uploadResume(page, CARD_A.title, CARD_A.company);
  const second = await createSharing(page, CARD_B.title, CARD_B.company, first.resumeFileId);
  await expect(page.getByText('我的岗位卡 2 张')).toBeVisible();
  await expect(listCard(page, CARD_A.title, CARD_A.company)).toBeVisible();
  await expect(listCard(page, CARD_B.title, CARD_B.company)).toBeVisible();
  return { fileId: first.resumeFileId, cardA: first.id, cardB: second };
}

/** 只点掉这张卡。不断言确认框文案。那是 T49-05。 */
async function deleteCard(page: Page, title: string) {
  const row = page.getByRole('listitem').filter({ hasText: title });
  await row.getByRole('button', { name: '更多操作' }).click();
  await row.getByRole('button', { name: '删除', exact: true }).click();
  await page.getByRole('button', { name: '确认删除' }).click();
  await expect(row).toHaveCount(0);
}

async function generate(page: Page, title: string, company: string) {
  await listCard(page, title, company).click();
  await expect(page.getByText(`面试准备 · ${title}`)).toBeVisible();
  await page.getByRole('button', { name: '生成', exact: true }).click();
  await expect(page.getByText('已完成', { exact: true })).toBeVisible({ timeout: 30_000 });
}

async function openMatch(page: Page) {
  await page.getByRole('link', { name: '1c 简历匹配度' }).click();
  await expect(page).toHaveURL(/\/prep\/match$/);
  await expect(page.getByTestId('match-panel')).toBeVisible();
}

async function expectMatch(page: Page, title: string, company: string) {
  await listCard(page, title, company).click();
  await expect(page.getByText(`面试准备 · ${title}`)).toBeVisible();
  const panel = page.getByTestId('match-panel');
  await expect(panel.getByTestId('match-score')).toHaveText('86/100');
  await expect(panel.getByRole('heading', { name: '匹配优势' })).toBeVisible();
  await expect(panel.getByText(STRENGTH)).toBeVisible();
  await expect(panel.getByTestId('evidence').filter({ hasText: QUOTE }).first()).toBeVisible();
  await expect(panel.locator('[data-copy-key="prep.match_no_resume"]')).toHaveCount(0);
  await expect(panel.locator('[data-cell="J1"]')).toHaveCount(0);
}

async function readCard(page: Page, id: string): Promise<CardRead> {
  return page.evaluate(async (cardId) => {
    const res = await fetch(`/api/v1/job-cards/${cardId}`, { credentials: 'same-origin' });
    const text = await res.text();
    const body = (text ? JSON.parse(text) : {}) as {
      code?: string;
      resume_file_id?: string | null;
      has_resume?: boolean;
      match?: {
        score?: number;
        basis?: string;
        strengths?: string[];
        skills?: { evidence?: { quote?: string }[] }[];
      };
    };
    const quotes = (body.match?.skills ?? []).flatMap((skill) =>
      (skill.evidence ?? []).map((item) => item.quote ?? ''),
    );
    return {
      status: res.status,
      code: body.code ?? null,
      resume_file_id: body.resume_file_id ?? null,
      has_resume: body.has_resume ?? null,
      match: {
        score: body.match?.score ?? null,
        basis: body.match?.basis ?? null,
        strengths: body.match?.strengths ?? [],
        quotes,
      },
    };
  }, id);
}

async function resumeNames(page: Page) {
  return page.evaluate(async () => {
    const res = await fetch('/api/v1/files?purpose=resume', { credentials: 'same-origin' });
    const body = (await res.json()) as { items?: { id?: string; filename?: string }[] };
    return (body.items ?? []).map((item) => ({
      id: item.id ?? '',
      filename: item.filename ?? '',
    }));
  });
}

test.beforeEach(async ({ page }) => {
  watch = '';
  hits = [];
  await installFetch(page);
  await installRoutes(page);
  await loginOnboarded(page);
  await openPrep(page);
});

test('AC-09-47 (a) 两卡共享简历，删一卡后另一卡简历区仍在', async ({ page }) => {
  const { fileId, cardA, cardB } = await sharedPair(page);

  await setWatch(page, 'file-delete');
  await deleteCard(page, CARD_A.title);
  expect(hits).toEqual([]);
  await setWatch(page, '');

  await expect(page.getByText('我的岗位卡 1 张')).toBeVisible();
  await expect(listCard(page, CARD_B.title, CARD_B.company)).toBeVisible();
  await expect(page.getByText(`面试准备 · ${CARD_B.title}`)).toBeVisible();
  await expect(page.getByText(`面试准备 · ${CARD_A.title}`)).toHaveCount(0);

  const row = page.getByRole('listitem').filter({ hasText: CARD_B.title });
  await row.getByRole('button', { name: '更多操作' }).click();
  await row.getByRole('button', { name: '编辑', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '编辑岗位卡' });
  const field = editor.getByTestId('resume-field');
  const select = field.getByRole('combobox', { name: '已有简历' });
  await expect(field).toBeVisible();
  await expect(select.locator('option:checked')).toHaveText(RESUME_NAME);
  await expect(select).toHaveValue(fileId);
  await expect(field.getByRole('button', { name: '删除简历' })).toBeVisible();
  await editor.getByRole('button', { name: '取消' }).click();
  await expect(editor).toBeHidden();

  const names = await resumeNames(page);
  expect(names).toEqual([{ id: fileId, filename: RESUME_NAME }]);
  const kept = await readCard(page, cardB);
  const gone = await readCard(page, cardA);
  expect(kept.status).toBe(200);
  expect(kept.resume_file_id).toBe(fileId);
  expect(kept.has_resume).toBe(true);
  expect(gone.status).toBe(404);
  expect(gone.code).toBe('NOT_FOUND');
});

test('AC-09-47 (b) 删共享简历后两卡匹配快照仍可查看，新建卡简历区为空', async ({ page }) => {
  test.setTimeout(120_000);
  const { fileId, cardA, cardB } = await sharedPair(page);
  await generate(page, CARD_B.title, CARD_B.company);
  await generate(page, CARD_A.title, CARD_A.company);
  await openMatch(page);
  await expectMatch(page, CARD_A.title, CARD_A.company);
  await expectMatch(page, CARD_B.title, CARD_B.company);

  const beforeA = await readCard(page, cardA);
  const beforeB = await readCard(page, cardB);
  expect(beforeA.resume_file_id).toBe(fileId);
  expect(beforeB.resume_file_id).toBe(fileId);
  expect(beforeA.match.score).toBe(86);
  expect(beforeA.match.basis).toBe('resume');
  expect(beforeA.match.strengths).toContain(STRENGTH);
  expect(beforeA.match.quotes).toContain(QUOTE);
  expect(beforeB.match).toEqual(beforeA.match);

  await setWatch(page, 'regen');
  const row = page.getByRole('listitem').filter({ hasText: CARD_B.title });
  await row.getByRole('button', { name: '更多操作' }).click();
  await row.getByRole('button', { name: '编辑', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '编辑岗位卡' });
  await editor.getByRole('button', { name: '删除简历' }).click();
  const confirm = page.getByRole('dialog', { name: '删除这份简历？' });
  await confirm.getByRole('button', { name: '确认删除' }).click();
  await expect(confirm).toBeHidden();
  const cleared = editor.getByTestId('resume-field').getByRole('combobox', { name: '已有简历' });
  await expect(cleared.locator('option')).toHaveText(['不选简历']);
  await expect(cleared).toHaveValue('');
  await editor.getByRole('button', { name: '取消' }).click();
  await expect(editor).toBeHidden();

  await expectMatch(page, CARD_A.title, CARD_A.company);
  await expectMatch(page, CARD_B.title, CARD_B.company);

  const listed = page.waitForResponse(
    (response) =>
      response.request().method() === 'GET' &&
      pathOf(response.url()) === '/api/v1/files' &&
      response.url().includes('purpose=resume'),
  );
  await page.getByRole('button', { name: '新建岗位卡' }).first().click();
  const created = page.getByRole('dialog', { name: '新建岗位卡' });
  await listed;
  const field = created.getByTestId('resume-field');
  const select = field.getByRole('combobox', { name: '已有简历' });
  await expect(field).toBeVisible();
  await expect(select).toHaveValue('');
  await expect(select.locator('option')).toHaveText(['不选简历']);
  await expect(field).not.toContainText(RESUME_NAME);
  await expect(field.getByRole('button', { name: '删除简历' })).toHaveCount(0);
  await created.getByRole('button', { name: '取消' }).click();
  await expect(created).toBeHidden();

  expect(hits).toEqual([]);
  const afterA = await readCard(page, cardA);
  const afterB = await readCard(page, cardB);
  expect(afterA.status).toBe(200);
  expect(afterB.status).toBe(200);
  expect(afterA.resume_file_id).toBeNull();
  expect(afterB.resume_file_id).toBeNull();
  expect(afterA.match).toEqual(beforeA.match);
  expect(afterB.match).toEqual(beforeB.match);
  expect(await resumeNames(page)).toEqual([]);
  await expect(listCard(page, CARD_A.title, CARD_A.company)).toBeVisible();
  await expect(listCard(page, CARD_B.title, CARD_B.company)).toBeVisible();
});
