/**
 * T49-03：岗位准备内容展示。浏览器 MSW，只在 Chromium 上跑。
 * 不改 web/src/mocks/fe-a-prep.ts。真相局、策略卡、三档证据和押题开关打开后的题组
 * 用 page.route 注入。带 x-e2e-inject 的 GET 不进 MSW，由本文件应答。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page, type Route } from '@playwright/test';
import { loginOnboarded } from './helpers/login';

test.use({ viewport: { width: 1280, height: 2000 } });
test.describe.configure({ timeout: 90_000 });
test.skip(({ browserName }) => browserName !== 'chromium', '岗位准备内容只在 Chromium 上跑');

const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );
const CARD_KEY = 'laoji.prep.card';
const TITLE = '数据开发';
const COMPANY = '示例公司';

const CATEGORIES = [
  ['self_awareness', '自我认知'],
  ['project', '项目经历'],
  ['technical', '专业题型'],
  ['behavioral', '行为面试'],
  ['learning', '学习能力'],
  ['pressure', '压力面'],
] as const;

const FIRST_QUESTION = '00000000-0000-4000-8000-0000000000c1';

type Mode = 'match' | 'truth' | 'questions';
type Plan = { id: string; mode: Mode };

const box: { plan: Plan | null } = { plan: null };

function swBody() {
  const raw = readFileSync(join(process.cwd(), 'public/mockServiceWorker.js'), 'utf8');
  const needle = 'const { request } = event';
  if (!raw.includes(needle)) throw new Error('mockServiceWorker.js fetch handler changed');
  return raw.replace(
    needle,
    `${needle}\n  if (request.headers.get('x-e2e-inject') === '1') return`,
  );
}

function questions() {
  const items = [];
  let n = 0;
  for (const [category] of CATEGORIES) {
    for (let i = 0; i < 2; i += 1) {
      n += 1;
      items.push({
        id: n === 1 ? FIRST_QUESTION : `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
        category,
        stem: `${category} 题 ${i + 1}`,
        skill: i === 0 ? 'Hive' : '口径',
        basis: 'jd',
        entry_ids: [],
        points: ['先写清考察口径', '再举一个项目例子'],
        status: 'unpracticed',
      });
    }
  }
  return items;
}

function matchBody() {
  return {
    score: 76,
    confidence: 'normal' as const,
    basis: 'resume' as const,
    strengths: ['Hive 与离线开发'],
    improvements: ['指标治理还可以补笔记'],
    skills: [
      {
        name: 'Hive',
        level: 'mastered' as const,
        evidence: [{ type: 'resume' as const, ref_id: 'file-1', quote: '熟悉 Hive SQL' }],
      },
      {
        name: 'Spark',
        level: 'partial' as const,
        evidence: [{ type: 'entry' as const, ref_id: 'entry-1', quote: '离线任务笔记' }],
      },
      {
        name: '沟通',
        level: 'gap' as const,
        evidence: [{ type: 'self' as const, ref_id: 'self-1', quote: '做过口径对齐' }],
      },
    ],
  };
}

function cardBody(id: string, mode: Mode) {
  const asking = mode === 'questions';
  return {
    id,
    title: TITLE,
    company: COMPANY,
    has_resume: false,
    phase: 'done',
    analyze_status: 'ready',
    progress: 100,
    step_status: { breakdown: 'ok', match: 'ok', plan: 'ok' },
    questions_status: asking ? 'ready' : 'none',
    match_score: 76,
    match_basis: 'resume',
    confidence: 'normal',
    updated_at: '2026-10-29T00:00:00.000Z',
    breakdown: {
      summary: '这个岗位要做离线数仓、任务开发和指标口径。',
      skills: [
        { name: 'Hive', kind: 'hard', weight: 40 },
        { name: 'Spark', kind: 'hard', weight: 30 },
        { name: '沟通', kind: 'soft', weight: 30 },
      ],
      career_paths: [
        { track: 'tech_expert', desc: '深耕计算引擎与数仓模型' },
        { track: 'biz_expert', desc: '把指标口径和业务对齐' },
        { track: 'general', desc: '数据质量与协作可以迁移到别的团队' },
      ],
      ...(mode === 'truth'
        ? {
            truth: {
              strengths: ['有离线数仓经验'],
              challenges: ['业务口径变化快'],
              advice: '先把指标定义写清楚再谈优化',
            },
          }
        : {}),
    },
    match: matchBody(),
    plan: {
      checklist: [],
      ...(mode === 'truth'
        ? {
            strategy: [
              {
                title: '用项目讲指标',
                why: '岗位强调口径',
                action: '去补笔记',
                follow_up: '如果口径冲突你怎么处理',
              },
            ],
          }
        : {}),
    },
    ...(asking ? { questions: questions(), generic_questions: false } : {}),
  };
}

function summaryOf(card: ReturnType<typeof cardBody>) {
  return {
    id: card.id,
    title: card.title,
    company: card.company,
    has_resume: card.has_resume,
    phase: card.phase,
    analyze_status: card.analyze_status,
    step_status: card.step_status,
    questions_status: card.questions_status,
    match_score: card.match_score,
    match_basis: card.match_basis,
    confidence: card.confidence,
    progress: card.progress,
    updated_at: card.updated_at,
  };
}

function configBody(questionsOn: boolean) {
  return {
    wechat_login_enabled: false,
    resume_upload_enabled: true,
    terms_version: 'v1',
    feature_questions_enabled: questionsOn,
    job_cards_max: 50,
    resume_files_max: 20,
  };
}

async function fulfillInject(route: Route) {
  const req = route.request();
  if (req.headers()['x-e2e-inject'] !== '1' || !box.plan) {
    await route.fallback();
    return;
  }
  const path = new URL(req.url()).pathname;
  if (req.method() === 'GET' && path.endsWith('/config/public')) {
    await route.fulfill({ json: configBody(box.plan.mode === 'questions') });
    return;
  }
  if (req.method() === 'GET' && path.endsWith('/job-cards')) {
    await route.fulfill({
      json: { items: [summaryOf(cardBody(box.plan.id, box.plan.mode))], next_cursor: null },
    });
    return;
  }
  const detail = path.match(/\/job-cards\/([^/]+)$/);
  if (req.method() === 'GET' && detail?.[1]) {
    await route.fulfill({ json: cardBody(decodeURIComponent(detail[1]), box.plan.mode) });
    return;
  }
  await route.fallback();
}

async function install(page: Page) {
  box.plan = null;
  // 注册脚本的请求挂在浏览器上下文上。页面路由接不到它，补丁就装不进 worker。
  await page.context().route('**/mockServiceWorker.js', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/javascript; charset=utf-8',
      headers: { 'cache-control': 'no-store' },
      body: swBody(),
    });
  });
  await page.route('**/api/v1/**', fulfillInject);
  await page.addInitScript(() => {
    const calls: string[] = [];
    (window as unknown as { __e2eApi: string[] }).__e2eApi = calls;
    const orig = window.fetch.bind(window);
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      calls.push(`${method} ${url}`);
      const inject = sessionStorage.getItem('e2e-inject') === '1';
      const path = (() => {
        try {
          return new URL(url, location.origin).pathname;
        } catch {
          return '';
        }
      })();
      const tagged =
        inject &&
        method === 'GET' &&
        (path.endsWith('/config/public') ||
          path.endsWith('/job-cards') ||
          /\/job-cards\/[^/]+$/.test(path));
      if (!tagged) return orig(input, init);
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      headers.set('x-e2e-inject', '1');
      if (input instanceof Request) return orig(new Request(input, { headers }));
      return orig(input, { ...init, headers });
    };
  });
}

async function apiLog(page: Page) {
  return page.evaluate(() => (window as unknown as { __e2eApi: string[] }).__e2eApi);
}

async function openPrep(page: Page) {
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '面试准备' })
    .click();
  await expect(page.getByTestId('prep-app')).toBeVisible();
  await expect(page.getByTestId('empty-new')).toBeVisible();
}

async function createCard(page: Page) {
  await page.getByTestId('empty-new').click();
  const dialog = page.getByRole('dialog', { name: '新建岗位卡' });
  await dialog.getByRole('textbox', { name: '岗位名' }).fill(TITLE);
  await dialog.getByRole('textbox', { name: '公司' }).fill(COMPANY);
  await dialog.getByRole('textbox', { name: 'JD' }).fill(JD);
  await dialog.getByRole('button', { name: '保存并解析', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(`面试准备 · ${TITLE}`)).toBeVisible();
  const id = await page.evaluate((key) => sessionStorage.getItem(key), CARD_KEY);
  expect(id).toBeTruthy();
  return id as string;
}

async function showInjected(page: Page, mode: Mode) {
  const id = await createCard(page);
  box.plan = { id, mode };
  await page.evaluate(() => sessionStorage.setItem('e2e-inject', '1'));
  await page.reload();
  await expect(page.getByText(`面试准备 · ${TITLE}`)).toBeVisible();
  return id;
}

test.beforeEach(async ({ page }) => {
  await install(page);
  await loginOnboarded(page);
  await openPrep(page);
});

test('AC-09-2 解析出核心解读、硬软技能和三条发展线，只计 1 次 jobprep', async ({ page }) => {
  await createCard(page);
  await expect(page.getByTestId('quota-left')).toContainText('8/10');
  await page.getByTestId('generate').click();
  await expect(page.getByTestId('breakdown')).toContainText('离线数仓', { timeout: 30_000 });
  await expect(page.locator('[data-kind="hard"]')).toHaveCount(2);
  await expect(page.locator('[data-kind="soft"]')).toHaveCount(1);
  await expect(page.getByTestId('breakdown')).toContainText('硬实力');
  await expect(page.getByTestId('breakdown')).toContainText('软实力');
  await expect(page.getByTestId('career-paths').locator('li')).toHaveCount(3);
  await expect(page.getByTestId('career-paths')).toContainText('技术专家线');
  await expect(page.getByTestId('career-paths')).toContainText('业务专家线');
  await expect(page.getByTestId('career-paths')).toContainText('行业通用线');
  await expect(page.getByTestId('progress')).toHaveAttribute('data-progress', '100', {
    timeout: 30_000,
  });
  await expect(page.getByTestId('quota-left')).toContainText('9/10');

  const quota = await page.evaluate(async () => {
    const res = await fetch('/api/v1/quota', { credentials: 'same-origin' });
    return (await res.json()) as {
      items?: {
        key?: string;
        used?: number;
        reserved?: number;
        limit?: number;
        remaining?: number;
      }[];
    };
  });
  const row = quota.items?.find((item) => item.key === 'jobprep_daily');
  expect(row).toMatchObject({ used: 1, reserved: 0, limit: 10, remaining: 9 });
  const posts = (await apiLog(page)).filter(
    (line) => line.startsWith('POST ') && line.includes('/breakdown'),
  );
  expect(posts).toHaveLength(1);
});

test('AC-09-3 匹配分为 0–100 整数，每技能三档，证据标来源', async ({ page }) => {
  await showInjected(page, 'match');
  await page.getByTestId('tab-match').click();
  await expect(page).toHaveURL(/\/prep\/match$/);
  const score = page.getByTestId('match-score');
  await expect(score).toHaveText('76/100');
  const value = Number((await score.textContent())?.split('/')[0]);
  expect(Number.isInteger(value)).toBe(true);
  expect(value).toBeGreaterThanOrEqual(0);
  expect(value).toBeLessThanOrEqual(100);
  const skills = page.getByTestId('skills');
  await expect(skills).toContainText('已掌握');
  await expect(skills).toContainText('部分');
  await expect(skills).toContainText('缺口');
  await expect(skills).toContainText('简历');
  await expect(skills).toContainText('条目');
  await expect(skills).toContainText('自述');
  await expect(skills).toContainText('熟悉 Hive SQL');
  await expect(page.getByTestId('evidence')).toHaveCount(3);
});

test('AC-09-12 ③④⑤灰态即将开放，点击不发请求', async ({ page }) => {
  const steps = [
    [2, '面试押题'],
    [3, '面试辅助'],
    [4, '模拟面试'],
    [5, '面试复盘'],
  ] as const;
  for (const [n, label] of steps) {
    const step = page.getByTestId(`step-${n}`);
    await expect(step).toHaveAttribute('data-coming-soon', 'true');
    await expect(step).toHaveAttribute('aria-disabled', 'true');
    await expect(step).toHaveJSProperty('tagName', 'SPAN');
    await expect(step).toContainText(label);
    await expect(step.locator('[data-copy-key="prep.coming_soon"]')).toHaveText('即将开放');
    const parentClass = await step.evaluate((el) => el.parentElement?.className ?? '');
    expect(parentClass).toContain('text-fg-3');
  }
  await expect(page.getByRole('link', { name: /面试辅助|模拟面试|面试复盘/ })).toHaveCount(0);
  await expect(page.getByTestId('prep-app')).not.toContainText('二期');

  const mark = (await apiLog(page)).length;
  for (const [n] of steps) await page.getByTestId(`step-${n}`).click();
  await page.waitForTimeout(500);
  expect((await apiLog(page)).slice(mark)).toEqual([]);
  await expect(page).toHaveURL(/\/prep$/);

  await page.goto('/prep/questions');
  await expect(page).toHaveURL(/\/prep$/);
  await expect(page.getByTestId('questions-panel')).toHaveCount(0);
  await expect(page.getByTestId('prep-app')).toBeVisible();
});

test('AC-09-14 真相局与策略卡字段齐', async ({ page }) => {
  await showInjected(page, 'truth');
  const truth = page.getByTestId('truth');
  await expect(truth.getByRole('heading', { name: '岗位真相局' })).toBeVisible();
  await expect(truth.getByRole('heading', { name: '优势' })).toBeVisible();
  await expect(truth.getByRole('heading', { name: '挑战' })).toBeVisible();
  await expect(truth.getByRole('heading', { name: '避雷建议' })).toBeVisible();
  await expect(truth).toContainText('有离线数仓经验');
  await expect(truth).toContainText('业务口径变化快');
  await expect(truth).toContainText('先把指标定义写清楚再谈优化');

  await page.getByTestId('tab-match').click();
  const strategy = page.getByTestId('strategy');
  await expect(strategy.getByRole('heading', { name: '面试策略' })).toBeVisible();
  await expect(strategy).toContainText('用项目讲指标');
  await expect(strategy).toContainText('为何');
  await expect(strategy).toContainText('岗位强调口径');
  await expect(strategy).toContainText('行动');
  await expect(strategy).toContainText('去补笔记');
  await expect(strategy).toContainText('追问');
  await expect(strategy).toContainText('如果口径冲突你怎么处理');
});

test('AC-09-15 押题 6 类、10–20 题，展开见考察点和要点', async ({ page }) => {
  await showInjected(page, 'questions');
  const step2 = page.getByTestId('step-2');
  await expect(step2).toHaveJSProperty('tagName', 'A');
  await expect(step2).toHaveAttribute('href', '/prep/questions');
  await expect(step2).not.toHaveAttribute('data-coming-soon', 'true');
  await step2.click();
  await expect(page).toHaveURL(/\/prep\/questions$/);
  await expect(page.getByTestId('questions-panel')).toBeVisible();
  await expect(page.getByTestId('questions-loading')).toHaveCount(0);

  let total = 0;
  for (const [category, label] of CATEGORIES) {
    const group = page.getByTestId(`question-group-${category}`);
    await expect(group).toBeVisible();
    await expect(page.getByRole('heading', { name: new RegExp(label) })).toBeVisible();
    const count = Number(await page.getByTestId(`question-count-${category}`).textContent());
    expect(count).toBe(2);
    expect(await group.getAttribute('data-count')).toBe('2');
    total += count;
  }
  expect(total).toBeGreaterThanOrEqual(10);
  expect(total).toBeLessThanOrEqual(20);

  const toggle = page.getByTestId(`expand-${FIRST_QUESTION}`);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const focus = page.getByTestId(`focus-${FIRST_QUESTION}`);
  await expect(focus.getByText('考察点', { exact: true })).toBeVisible();
  await expect(focus.getByText('Hive', { exact: true })).toBeVisible();
  await expect(focus.getByText('回答要点', { exact: true })).toBeVisible();
  await expect(focus.getByText('先写清考察口径', { exact: true })).toBeVisible();
});
