/**
 * T48-07：岗位准备护栏。浏览器 MSW，只在 Chromium 上跑。
 * AC-09-8 清单勾选刷新仍在，去补笔记打开 /knowledge/new 并预填录入抽屉。
 * AC-09-10a 用 x-mock-scenario=quota_exhausted 让 GET /quota 报 jobprep 已用满。
 * AC-09-11 一分钟内第 3 次生成是 prep.too_fast，账本不加。
 * AC-09-24 引导态、J10、无简历仅供参考没有小己；新建/编辑弹窗是 mini。
 * 不打开 /prep/states，不改基线 PNG，不加可见文案。
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { COPY } from '@/lib/generated/error-map';
import { t } from '@/lib/i18n';
import { PREP_CATEGORY_ID, PREP_SPACE_ID } from '@/mocks/prep/ids';
import { loginOnboarded } from './helpers/login';

/** 居中对话框没有内部滚动。720 高时页脚「保存并解析」在视口外。 */
test.use({ viewport: { width: 1280, height: 2000 } });

test.skip(({ browserName }) => browserName !== 'chromium', '本 spec 只在 Chromium 上跑');

const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );
const SELF = '做过离线数仓和指标口径治理';
const EXHAUSTED = t('quota.exhausted', { 功能: '岗位解析' });
const HIVE = '补一条 Hive 分区笔记';

type Jobprep = { used: number; reserved: number; limit: number; remaining: number };

async function installScenario(page: Page) {
  await page.addInitScript(() => {
    const orig = window.fetch.bind(window);
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.includes('/api/v1/')) return orig(input, init);
      const req = new Request(input, init);
      const headers = new Headers(req.headers);
      const scenario = sessionStorage.getItem('e2e-mock-scenario');
      if (scenario) headers.set('x-mock-scenario', scenario);
      return orig(new Request(req, { headers }));
    };
  });
}

async function setScenario(page: Page, scenario: string | null) {
  await page.evaluate((next) => {
    if (next) sessionStorage.setItem('e2e-mock-scenario', next);
    else sessionStorage.removeItem('e2e-mock-scenario');
  }, scenario);
}

function isBreakdown(response: { url: () => string; request: () => { method: () => string } }) {
  return (
    response.request().method() === 'POST' &&
    /\/api\/v1\/job-cards\/[^/]+\/breakdown$/.test(new URL(response.url()).pathname)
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

async function createCard(page: Page, title: string, selfIntro?: string) {
  await page.getByRole('button', { name: '新建岗位卡' }).first().click();
  const dialog = page.getByRole('dialog', { name: '新建岗位卡' });
  await dialog.getByRole('textbox', { name: '岗位名' }).fill(title);
  await dialog.getByRole('textbox', { name: '公司' }).fill('示例公司');
  await dialog.getByRole('textbox', { name: 'JD' }).fill(JD);
  if (selfIntro) await dialog.getByRole('textbox', { name: '自述' }).fill(selfIntro);
  await dialog.getByRole('button', { name: '保存并解析', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(`面试准备 · ${title}`)).toBeVisible();
}

async function openEditor(page: Page, title: string) {
  const row = page.getByRole('listitem').filter({ hasText: title });
  await row.getByRole('button', { name: '更多操作' }).click();
  await row.getByRole('button', { name: '编辑', exact: true }).click();
  return page.getByRole('dialog', { name: '编辑岗位卡' });
}

async function assertMini(dialog: Locator) {
  const mini = dialog.locator('img[data-role="mini"]');
  await expect(mini).toHaveCount(1);
  await expect(mini).toHaveAttribute('alt', '小己');
  await expect(dialog.locator('[data-pose]')).toHaveCount(0);
}

async function assertNoMascot(page: Page) {
  const stage = page.getByTestId('prep-stage');
  await expect(stage.locator('img')).toHaveCount(0);
  await expect(stage.locator('[data-pose]')).toHaveCount(0);
  await expect(stage.locator('[data-role]')).toHaveCount(0);
}

/** 页面 fetch 走已安装的 MSW。可见的「剩 8/10」和桩的初始值一样，所以看账本。 */
async function readJobprep(page: Page): Promise<Jobprep> {
  return page.evaluate(async () => {
    const res = await fetch('/api/v1/quota');
    if (!res.ok) throw new Error(`quota ${res.status}`);
    const body = (await res.json()) as {
      items?: {
        key?: string;
        used?: number;
        reserved?: number;
        limit?: number;
        remaining?: number;
      }[];
    };
    const row = body.items?.find((item) => item.key === 'jobprep_daily');
    if (
      !row ||
      row.used == null ||
      row.reserved == null ||
      row.limit == null ||
      row.remaining == null
    ) {
      throw new Error('missing jobprep_daily');
    }
    return { used: row.used, reserved: row.reserved, limit: row.limit, remaining: row.remaining };
  });
}

function counted(row: Jobprep) {
  return row.used + row.reserved;
}

async function generate(page: Page) {
  const pending = page.waitForResponse(isBreakdown);
  await page.getByRole('button', { name: '生成', exact: true }).click();
  const res = await pending;
  expect(res.status()).toBe(202);
}

/** 卡片上方只留岗位拆解、简历匹配度。备战清单不再是页签。 */
async function expectTwoPrepTabs(page: Page) {
  const row = page.getByTestId('tab-analysis').locator('..');
  await expect(row.locator(':scope > *')).toHaveText(['岗位拆解', '简历匹配度']);
  await expect(page.getByTestId('step-plan')).toHaveCount(0);
  await expect(page.getByRole('link', { name: '备战清单' })).toHaveCount(0);
}

/** 清单在匹配页。点简历匹配度，等备战清单标题出现，再回到拆解页。 */
async function waitReady(page: Page) {
  await expectTwoPrepTabs(page);
  await page.getByRole('link', { name: '简历匹配度' }).click();
  await expect(page).toHaveURL(/\/prep\/match$/);
  await expect(page.getByRole('heading', { name: /备战清单/ })).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('tab-analysis').click();
  await expect(page).toHaveURL(/\/prep$/);
  await expect(page.getByRole('button', { name: '重新生成', exact: true })).toBeEnabled();
}

test.beforeEach(async ({ page }) => {
  await installScenario(page);
  await loginOnboarded(page);
  await openPrep(page);
});

test('AC-09-8 备战清单勾选刷新后仍在，去补笔记打开 P06 并预填空间和分类', async ({ page }) => {
  test.setTimeout(90_000);
  await createCard(page, '清单岗');
  await generate(page);
  await waitReady(page);
  await page.getByTestId('tab-match').click();
  await expect(page).toHaveURL(/\/prep\/match$/);

  const item = page.getByRole('listitem').filter({ hasText: HIVE });
  const box = item.getByRole('checkbox', { name: HIVE });
  await expect(box).toBeVisible();
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === 'PATCH' &&
      /\/api\/v1\/job-cards\/[^/]+\/checklist$/.test(new URL(response.url()).pathname),
  );
  // 勾选要等 PATCH 回来才变成受控的 checked。check() 会在点完立刻要求勾上。
  await box.click();
  expect((await saved).ok()).toBe(true);
  await expect(box).toBeChecked();

  await page.reload();
  await expect(page).toHaveURL(/\/prep\/match$/);
  await expect(page.getByText('面试准备 · 清单岗')).toBeVisible();
  const kept = page.getByRole('listitem').filter({ hasText: HIVE });
  await expect(kept.getByRole('checkbox', { name: HIVE })).toBeChecked();

  const note = kept.getByRole('link', { name: '去补笔记' });
  const href = new URL((await note.getAttribute('href')) ?? '', 'http://local');
  expect(href.searchParams.get('space_id')).toBeNull();
  expect(href.searchParams.get('category_id')).toBeNull();
  expect(href.searchParams.get('target_category_id')).toBe(PREP_CATEGORY_ID);
  await note.click();
  await expect(page).toHaveURL(/\/knowledge\/new\?/);
  const url = new URL(page.url());
  const cardId = url.searchParams.get('job_card_id') ?? '';
  const itemId = url.searchParams.get('checklist_item_id') ?? '';
  expect(url.searchParams.get('space_id')).toBeNull();
  expect(url.searchParams.get('category_id')).toBeNull();
  expect(url.searchParams.get('target_category_id')).toBe(PREP_CATEGORY_ID);
  expect(cardId).toBeTruthy();
  expect(itemId).not.toBe('');
  await expect(page.getByRole('heading', { name: '新建笔记' })).toBeVisible();
  const drawer = page.getByRole('dialog', { name: '录入' });
  await expect(drawer).toBeVisible();
  await expect(page.getByTestId('drawer-space')).toHaveValue(PREP_SPACE_ID);
  await expect(page.getByTestId('drawer-category')).toHaveValue(PREP_CATEGORY_ID);
  await expect(page.getByTestId('drawer-text')).toHaveValue('');
  await expect(drawer).not.toContainText(cardId);
  await expect(page.getByTestId('prep-return')).toHaveAttribute('href', new RegExp(cardId));
  await expect(page.getByTestId('prep-return')).toHaveAttribute('href', new RegExp(itemId));
});

test('AC-09-10a 岗位解析用满 10 次后重新生成置灰并显示 quota.exhausted', async ({ page }) => {
  test.setTimeout(90_000);
  await createCard(page, '满额岗');
  await generate(page);
  await waitReady(page);

  await setScenario(page, 'quota_exhausted');
  await page.reload();
  await expect(page.getByText('面试准备 · 满额岗')).toBeVisible();

  const row = await readJobprep(page);
  expect(row).toEqual({ used: 10, reserved: 0, limit: 10, remaining: 0 });
  const again = page.getByTestId('generate');
  await expect(again).toHaveText('重新生成');
  await expect(again).toBeDisabled();
  const note = page.locator('[data-cell="S36"][data-copy-key="quota.exhausted"]');
  await expect(note).toHaveText(EXHAUSTED);
  await expect(page.getByTestId('quota-left')).toHaveText('岗位解析今日剩 0/10');
  await expect(page.locator('[data-quota="jobprep_daily"]')).toContainText('0/10');
});

test('AC-09-11 一分钟内第 3 次生成提示 prep.too_fast 且不计次', async ({ page }) => {
  test.setTimeout(90_000);
  await createCard(page, '甲');
  await generate(page);
  const first = await readJobprep(page);
  expect(counted(first)).toBe(1);

  await createCard(page, '乙');
  await generate(page);
  const second = await readJobprep(page);
  expect(counted(second)).toBe(counted(first) + 1);

  await createCard(page, '丙');
  const pending = page.waitForResponse(isBreakdown);
  await page.getByRole('button', { name: '生成', exact: true }).click();
  const denied = await pending;
  expect(denied.status()).toBe(429);
  const body = (await denied.json()) as { code?: string; details?: { scope?: string } };
  expect(body.code).toBe('RATE_LIMITED');
  expect(body.details?.scope).toBe('jobprep');
  const inline = page.getByTestId('inline-error');
  await expect(inline).toHaveAttribute('data-copy-key', 'prep.too_fast');
  await expect(inline).toHaveText(COPY['prep.too_fast']);

  const third = await readJobprep(page);
  expect(counted(third)).toBe(counted(second));
  expect(third.remaining).toBe(second.remaining);
  expect(third.limit).toBe(10);
  await expect(page.getByTestId('quota-left')).toHaveText(
    `岗位解析今日剩 ${third.remaining}/${third.limit}`,
  );
  await expect(page.getByText('面试准备 · 丙')).toBeVisible();
});

test('AC-09-24 引导态和无简历仅供参考没有小己，新建和编辑弹窗是 mini', async ({ page }) => {
  test.setTimeout(90_000);
  await page.getByRole('button', { name: '新建岗位卡' }).first().click();
  const created = page.getByRole('dialog', { name: '新建岗位卡' });
  await assertMini(created);
  await created.getByRole('button', { name: '取消' }).click();
  await expect(created).toBeHidden();

  await createCard(page, '引导岗');
  const editor = await openEditor(page, '引导岗');
  await assertMini(editor);
  await expect(editor.locator('[data-copy-key="prep.cross_border"]')).toBeVisible();
  await editor.getByRole('button', { name: '取消' }).click();
  await expect(editor).toBeHidden();

  await generate(page);
  await waitReady(page);
  await page.getByTestId('tab-match').click();
  await expect(page.locator('[data-cell="J2"] [data-copy-key="prep.match_guide"]')).toHaveText(
    COPY['prep.match_guide'],
  );
  await assertNoMascot(page);

  await page.getByRole('button', { name: '写自述' }).click();
  const selfDialog = page.getByRole('dialog', { name: '编辑岗位卡' });
  await assertMini(selfDialog);
  await selfDialog.getByRole('button', { name: '取消' }).click();
  await expect(selfDialog).toBeHidden();

  await createCard(page, '自述岗', SELF);
  await generate(page);
  await waitReady(page);
  await page.getByTestId('tab-match').click();
  await expect(page).toHaveURL(/\/prep\/match$/);
  await expect(page.locator('[data-cell="J1"] [data-copy-key="prep.match_no_resume"]')).toHaveText(
    COPY['prep.match_no_resume'],
  );
  await expect(page.getByTestId('match-score')).toBeVisible();
  await assertNoMascot(page);
});

test('AC-09-24 步骤失败 J10 没有小己', async ({ page }) => {
  test.setTimeout(90_000);
  await createCard(page, '失败岗');
  await setScenario(page, 'step2_fail');
  await generate(page);
  await expect(page.locator('[data-cell="J10"][data-copy-key="prep.step_failed"]')).toHaveText(
    COPY['prep.step_failed'],
    { timeout: 30_000 },
  );
  await expect(page.getByTestId('progress')).toHaveAttribute('data-progress', '0');
  await expect(page.getByText(COPY['prep.generating'])).toHaveCount(0);
  await assertNoMascot(page);
});
