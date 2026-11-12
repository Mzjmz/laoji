/**
 * T39-03：岗位准备主路径。浏览器 MSW，不连外部服务，不删岗位卡。
 * 登录步骤内联（e2e/helpers/login.ts 归 T39-01）。
 * 押题开关默认关。本文件用 x-mock-feature: questions 只打开这条用例的 mock。
 * 分析失败的附录 F key 是 prep.failed（AC-09-9）。ai.failed 只用于整理。
 */
import { expect, test, type Page } from '@playwright/test';

/** 居中对话框没有内部滚动。720 高时页脚「保存并解析」在视口外，点不到。 */
test.use({ viewport: { width: 1280, height: 2000 } });

const OTP = '123456';
const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );
const FAILED = '生成失败，可以重试，本次不扣次数';

type Tracked = { name: string; props: Record<string, unknown> };

async function installHooks(page: Page, questions: boolean) {
  await page.addInitScript((enableQuestions: boolean) => {
    sessionStorage.setItem('e2e-questions', enableQuestions ? '1' : '0');
    const names: Tracked[] = [];
    (window as unknown as { __e2eEvents: Tracked[] }).__e2eEvents = names;
    const orig = window.fetch.bind(window);
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.includes('/api/v1/')) return orig(input, init);
      const req = new Request(input, init);
      const headers = new Headers(req.headers);
      const scenario = sessionStorage.getItem('e2e-mock-scenario');
      if (scenario) headers.set('x-mock-scenario', scenario);
      if (sessionStorage.getItem('e2e-questions') === '1')
        headers.set('x-mock-feature', 'questions');
      const next = new Request(req, { headers });
      if (next.method === 'POST' && url.includes('/api/v1/events')) {
        void next
          .clone()
          .json()
          .then((body: { events?: { name?: string; props?: Record<string, unknown> }[] }) => {
            for (const ev of body.events ?? []) {
              if (!ev.name) continue;
              names.push({ name: ev.name, props: ev.props ?? {} });
            }
          })
          .catch(() => undefined);
      }
      return orig(next);
    };
  }, questions);
}

function tracked(page: Page): Promise<Tracked[]> {
  return page.evaluate(() => (window as unknown as { __e2eEvents: Tracked[] }).__e2eEvents);
}

async function login(page: Page) {
  await page.goto('/login');
  await expect(page.getByTestId('email-login')).toBeVisible();
  await page.getByTestId('terms').check();
  await page.getByTestId('email-login').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByTestId('email').fill('old@example.com');
  const send = dialog.getByTestId('send-code');
  await send.click();
  // SEND_OK 会把验证码清空。等倒计时出现再填，避免填进去又被清掉。
  await expect(send).toHaveText(/\d+s 后重发/);
  const code = dialog.getByTestId('code');
  await code.click();
  await code.fill(OTP);
  await expect(code).toHaveValue(OTP);
  await expect(dialog.getByTestId('submit')).toBeEnabled();
  await dialog.getByTestId('submit').click();
  await expect(page.locator('[data-page="P04"]')).toBeVisible();
}

async function openPrep(page: Page) {
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '面试准备' })
    .click();
  await expect(page.getByTestId('prep-app')).toBeVisible();
  await expect(page.getByTestId('empty-new')).toBeVisible();
}

/** 卡片上方只留岗位拆解、简历匹配度。备战清单不再是页签。 */
async function expectTwoPrepTabs(page: Page) {
  const row = page.getByTestId('tab-analysis').locator('..');
  await expect(row.locator(':scope > *')).toHaveText(['岗位拆解', '简历匹配度']);
  await expect(page.getByTestId('step-plan')).toHaveCount(0);
  await expect(page.getByRole('link', { name: '备战清单' })).toHaveCount(0);
}

/** 清单在匹配页。点简历匹配度，等备战清单标题出现。 */
async function waitForMatchChecklist(page: Page, timeout: number) {
  await expectTwoPrepTabs(page);
  await page.getByRole('link', { name: '简历匹配度' }).click();
  await expect(page).toHaveURL(/\/prep\/match$/);
  await expect(page.getByRole('heading', { name: /备战清单/ })).toBeVisible({ timeout });
}

async function saveCard(page: Page) {
  await page.getByTestId('empty-new').click();
  await page.getByRole('textbox', { name: '岗位名' }).fill('数据开发');
  await page.getByRole('textbox', { name: '公司' }).fill('示例公司');
  await page.getByRole('textbox', { name: 'JD' }).fill(JD);
  await page.getByRole('textbox', { name: '自述' }).fill('做过离线数仓和指标口径治理');
  await page.getByRole('button', { name: '保存并解析' }).click();
  await expect(page.getByTestId('card-dialog')).toBeHidden();
  await expect(page.getByTestId('generate')).toBeEnabled();
}

test('岗位准备主路径：粘贴 JD、生成、匹配、押题标记、清单勾选', async ({ page }) => {
  test.setTimeout(90_000);
  await installHooks(page, true);
  await login(page);
  await openPrep(page);
  await saveCard(page);
  await page.getByTestId('generate').click();
  await expect(page.getByTestId('breakdown')).toContainText('离线数仓', { timeout: 30_000 });
  await waitForMatchChecklist(page, 30_000);
  await page.getByTestId('tab-match').click();
  const matchPanel = page.getByTestId('match-panel');
  await expect(matchPanel.getByRole('heading', { name: '简历匹配度' })).toBeVisible();
  await expect(page.getByTestId('match-score')).toHaveText('58/100');

  await expect(page.getByTestId('step-2')).toHaveAttribute('href', '/prep/questions');
  await page.getByTestId('step-2').click();
  await expect(page).toHaveURL(/\/prep\/questions$/);
  await expect(page.getByTestId('questions-panel')).toBeVisible();
  await page.getByTestId('questions-generate').click();
  const expand = page.locator('[data-testid^="expand-"]');
  await expect(expand).toBeVisible();
  await expand.click();
  await expect(expand).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText('考察点', { exact: true })).toBeVisible();
  await expect(page.getByText('回答要点', { exact: true })).toBeVisible();
  const qid = ((await expand.getAttribute('data-testid')) ?? '').replace(/^expand-/, '');
  expect(qid).not.toBe('');
  await page.getByTestId(`practice-${qid}`).selectOption('mastered');
  await expect(page.getByTestId(`practice-${qid}`)).toHaveValue('mastered');
  await expect
    .poll(
      async () => {
        const rows = await tracked(page);
        return (
          rows.some((ev) => ev.name === 'question_expand' && ev.props.category === 'technical') &&
          rows.some((ev) => ev.name === 'question_mark' && ev.props.status === 'mastered')
        );
      },
      { timeout: 12_000 },
    )
    .toBe(true);

  await page.getByTestId('tab-match').click();
  await expect(page).toHaveURL(/\/prep\/match$/);
  const box = page.getByRole('checkbox', { name: '补一条 Hive 分区笔记' });
  await expect(box).toBeVisible();
  // 清单勾选要等 PATCH 回来才变成受控的 checked。check() 要求点完立刻勾上，会误判。
  await box.click();
  await expect(box).toBeChecked();
});

test('分析失败显示 prep.failed', async ({ page }) => {
  await installHooks(page, false);
  await login(page);
  await openPrep(page);
  await saveCard(page);
  await page.evaluate(() => sessionStorage.setItem('e2e-mock-scenario', 'step1_fail'));
  await page.getByTestId('generate').click();
  const failed = page.locator('[data-copy-key="prep.failed"]');
  await expect(failed).toBeVisible({ timeout: 20_000 });
  await expect(failed).toHaveText(FAILED);
  await expect(page.locator('[data-copy-key="ai.failed"]')).toHaveCount(0);
});
