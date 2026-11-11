/**
 * T41-06：岗位卡列表与详情。浏览器 MSW。
 * 多张卡的列表与切换、详情上的已完成 / 失败 / 进行中、编辑 JD 后详情里的 JD 更新。
 * 不点删除，不进 /prep/match 或 /prep/questions（那是 T39-03 的主路径）。
 * 登录用 e2e/helpers/login.ts。选择器用 getByRole / getByLabel，避开 T41-11 的组件改动。
 */
import { expect, test, type Page } from '@playwright/test';
import { COPY } from '@/lib/generated/error-map';
import { loginOnboarded } from './helpers/login';

/** 居中对话框没有内部滚动。720 高时页脚「保存并解析」在视口外。 */
test.use({ viewport: { width: 1280, height: 2000 } });

const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );
const JD_NEXT =
  '改写后的岗位说明：负责实时链路、指标口径治理和数据质量巡检，需要熟悉 Flink、Kafka 与 SQL。'.repeat(
    2,
  );

const CARD_OK = { title: '数仓开发', company: '甲公司' };
const CARD_FAIL = { title: '指标治理', company: '乙公司' };
const SUMMARY = '这个岗位要做离线数仓、任务开发和指标口径。';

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

async function openPrep(page: Page) {
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '面试准备' })
    .click();
  await expect(page.getByRole('button', { name: '新建岗位卡' }).first()).toBeVisible();
  await expect(page).toHaveURL(/\/prep$/);
}

function listCard(page: Page, title: string, company: string) {
  return page.getByRole('button', { name: new RegExp(`${title}\\s+${company} · 无简历`) });
}

/** 切换器按钮的可访问名称是标题和公司连在一起，中间没有空格。 */
function switcherCard(page: Page, title: string, company: string) {
  return page.getByRole('button', { name: `${title}${company}`, exact: true });
}

async function createCard(page: Page, title: string, company: string, jd = JD) {
  await page.getByRole('button', { name: '新建岗位卡' }).first().click();
  const dialog = page.getByRole('dialog', { name: '新建岗位卡' });
  await dialog.getByRole('textbox', { name: '岗位名' }).fill(title);
  await dialog.getByRole('textbox', { name: '公司' }).fill(company);
  await dialog.getByRole('textbox', { name: 'JD' }).fill(jd);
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

test.beforeEach(async ({ page }) => {
  await installScenario(page);
  await loginOnboarded(page);
  await openPrep(page);
});

test('多张岗位卡在列表和切换器里展示，点选后详情标题跟着变', async ({ page }) => {
  await createCard(page, CARD_OK.title, CARD_OK.company);
  await createCard(page, CARD_FAIL.title, CARD_FAIL.company);

  await expect(page.getByText('我的岗位卡 2 张')).toBeVisible();
  await expect(listCard(page, CARD_OK.title, CARD_OK.company)).toBeVisible();
  await expect(listCard(page, CARD_FAIL.title, CARD_FAIL.company)).toBeVisible();
  await expect(page.getByText(`面试准备 · ${CARD_FAIL.title}`)).toBeVisible();

  await listCard(page, CARD_OK.title, CARD_OK.company).click();
  await expect(page.getByText(`面试准备 · ${CARD_OK.title}`)).toBeVisible();
  await expect(page.getByText(`面试准备 · ${CARD_FAIL.title}`)).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '岗位解析' })).toBeVisible();

  await page.getByRole('button', { name: /当前岗位/ }).click();
  await expect(switcherCard(page, CARD_OK.title, CARD_OK.company)).toBeVisible();
  await expect(switcherCard(page, CARD_FAIL.title, CARD_FAIL.company)).toBeVisible();
  await switcherCard(page, CARD_FAIL.title, CARD_FAIL.company).click();
  await expect(page.getByText(`面试准备 · ${CARD_FAIL.title}`)).toBeVisible();
  await expect(page.getByText(`面试准备 · ${CARD_OK.title}`)).toHaveCount(0);
  await expect(page).toHaveURL(/\/prep$/);
  await expect(page.getByRole('dialog', { name: /删除/ })).toHaveCount(0);
});

test('详情显示进行中、步骤失败和已完成，切换后各卡状态还在', async ({ page }) => {
  test.setTimeout(90_000);
  await createCard(page, CARD_OK.title, CARD_OK.company);
  await createCard(page, CARD_FAIL.title, CARD_FAIL.company);

  await setScenario(page, 'step2_fail');
  await page.getByRole('button', { name: '生成', exact: true }).click();
  await expect(page.getByText(COPY['prep.step_failed'])).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(COPY['prep.generating'])).toHaveCount(0);
  await expect(page.getByText(COPY['prep.task_in_progress'])).toHaveCount(0);
  await expect(page.getByText(COPY['prep.failed'])).toHaveCount(0);
  await expect(page.getByText('已完成', { exact: true })).toHaveCount(0);
  await expect(page.getByText('0%', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: '岗位拆解' })).toBeVisible();
  await expect(page.getByText(SUMMARY)).toBeVisible();
  await expect(page.getByRole('link', { name: '备战清单' })).toHaveCount(0);
  await expect(page.getByText('备战清单', { exact: true })).toHaveAttribute(
    'data-status',
    'skipped',
  );
  await expect(page.getByRole('button', { name: '重试此步' })).toBeVisible();
  await expect(page.getByRole('button', { name: '重试此步' })).toBeEnabled();

  await setScenario(page, null);
  await listCard(page, CARD_OK.title, CARD_OK.company).click();
  await expect(page.getByText(`面试准备 · ${CARD_OK.title}`)).toBeVisible();
  await expect(page.getByText(COPY['prep.step_failed'])).toHaveCount(0);
  await expect(page.getByText('已完成', { exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: '生成', exact: true }).click();
  // UX90-04b：生成中只有一个进度块（已进行 m 分 s 秒 + 停止），不再显示 J24 与置灰的「重新生成」。
  const running = page.getByTestId('prep-running');
  await expect(running).toBeVisible();
  await expect(running).toContainText(/已进行 \d+ 分 \d+ 秒/);
  await expect(running.getByText(COPY['prep.generating_update'])).toBeVisible();
  await expect(page.getByTestId('stop-generate')).toHaveText(COPY['common.stop']);
  await expect(page.getByText(COPY['prep.task_in_progress'])).toHaveCount(0);
  await expect(page.getByRole('button', { name: '重新生成', exact: true })).toHaveCount(0);

  await expect(page.getByText('已完成', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('100%', { exact: true })).toBeVisible();
  await expect(page.getByText(COPY['prep.generating'])).toHaveCount(0);
  await expect(page.getByText(COPY['prep.task_in_progress'])).toHaveCount(0);
  await expect(page.getByText(COPY['prep.step_failed'])).toHaveCount(0);
  await expect(page.getByText(COPY['prep.failed'])).toHaveCount(0);
  await expect(page.getByRole('button', { name: '重试此步' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: '备战清单' })).toHaveAttribute('data-status', 'ok');
  await expect(page.getByRole('heading', { name: '岗位拆解' })).toBeVisible();
  await expect(page.getByText(SUMMARY)).toBeVisible();

  await page.getByRole('button', { name: /当前岗位/ }).click();
  await switcherCard(page, CARD_FAIL.title, CARD_FAIL.company).click();
  await expect(page.getByText(`面试准备 · ${CARD_FAIL.title}`)).toBeVisible();
  await expect(page.getByText(COPY['prep.step_failed'])).toBeVisible();
  await expect(page.getByText('已完成', { exact: true })).toHaveCount(0);
  await expect(page.getByText('0%', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: '备战清单' })).toHaveCount(0);
  await expect(page.getByText('备战清单', { exact: true })).toHaveAttribute(
    'data-status',
    'skipped',
  );
  await expect(page.getByRole('heading', { name: '岗位拆解' })).toBeVisible();

  await listCard(page, CARD_OK.title, CARD_OK.company).click();
  await expect(page.getByText('已完成', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: '备战清单' })).toHaveAttribute('data-status', 'ok');
  await expect(page.getByText(COPY['prep.step_failed'])).toHaveCount(0);
  await expect(page).toHaveURL(/\/prep$/);
});

test('编辑 JD 保存后，详情接口和再次打开的编辑框都是新 JD', async ({ page }) => {
  await createCard(page, CARD_OK.title, CARD_OK.company);

  const editor = await openEditor(page, CARD_OK.title);
  await expect(editor.getByRole('textbox', { name: 'JD' })).toHaveValue(JD);
  await editor.getByRole('textbox', { name: 'JD' }).fill(JD_NEXT);
  const pending = page.waitForResponse(
    (response) =>
      response.request().method() === 'PATCH' &&
      /\/api\/v1\/job-cards\/[^/]+$/.test(response.url()),
  );
  await editor.getByRole('button', { name: '保存', exact: true }).click();
  const saved = await pending;
  expect(saved.ok()).toBe(true);
  const sent = saved.request().postDataJSON() as { title?: string; jd_text?: string };
  expect(sent.title).toBe(CARD_OK.title);
  expect(sent.jd_text).toBe(JD_NEXT);
  const body = (await saved.json()) as { title?: string; jd_text?: string; stale?: boolean };
  expect(body.title).toBe(CARD_OK.title);
  expect(body.jd_text).toBe(JD_NEXT);
  expect(body.stale).toBe(true);
  await expect(editor).toBeHidden();
  await expect(page.getByText('我的岗位卡 1 张')).toBeVisible();
  await expect(page.getByText(`面试准备 · ${CARD_OK.title}`)).toBeVisible();

  const detail = page.waitForResponse(
    (response) =>
      response.request().method() === 'GET' && /\/api\/v1\/job-cards\/[^/]+$/.test(response.url()),
  );
  const again = await openEditor(page, CARD_OK.title);
  const loaded = await detail;
  expect(loaded.ok()).toBe(true);
  const card = (await loaded.json()) as { jd_text?: string; title?: string };
  expect(card.title).toBe(CARD_OK.title);
  expect(card.jd_text).toBe(JD_NEXT);
  await expect(again.getByRole('textbox', { name: 'JD' })).toHaveValue(JD_NEXT);
  await expect(page).toHaveURL(/\/prep$/);
});
