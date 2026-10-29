/**
 * T49-04：无简历 / 低置信匹配态。
 * 登录和额度仍走浏览器 MSW。岗位卡的匹配态由 page.route 注入，
 * 不改 web/src/mocks/fe-a-prep.ts。附录 F 只用 data-copy-key。
 * 选择器跟 prep-flow / prep-resume：操作用 getByRole，只在 Chromium 上跑。
 */
import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import { COPY } from '@/lib/generated/error-map';
import { loginOnboarded } from './helpers/login';

/** 居中对话框没有内部滚动。720 高时页脚「保存并解析」在视口外。 */
test.use({ viewport: { width: 1280, height: 2000 } });

const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );

type Scenario = 'self' | 'kb' | 'none' | 'high' | 'low' | 'pending';
type Basis = 'resume' | 'kb' | 'self' | 'none';
type Confidence = 'low' | 'normal' | null;
type Evidence = { type: 'resume' | 'entry' | 'self'; ref_id: string; quote: string };
type Skill = { name: string; level: 'mastered' | 'partial' | 'gap'; evidence: Evidence[] };
type Match = {
  score: number | null;
  confidence: Confidence;
  basis: Basis;
  strengths: string[];
  improvements: string[];
  skills: Skill[];
};
type Card = {
  id: string;
  title: string;
  company: string | null;
  has_resume: boolean;
  analyze_status: 'none' | 'ready';
  step_status: { breakdown: 'ok' | 'pending'; match: 'ok' | 'pending'; plan: 'ok' | 'pending' };
  questions_status: 'none';
  match_score: number | null;
  match_basis: Basis | null;
  confidence: Confidence;
  progress: number;
  phase: 'done';
  updated_at: string;
  created_at: string;
  jd_text: string;
  jd_file_id: null;
  resume_file_id: string | null;
  j14_free_regen_used: false;
  redact_status: 'pending' | null;
  redact_fail_reason: null;
  self_intro: string | null;
  stale: false;
  last_error: null;
  breakdown: null;
  plan: null;
  match: Match | null;
  generic_questions: false;
  questions: null;
  notice: null;
};
type JobInput = {
  title?: string;
  company?: string | null;
  jd_text?: string;
  resume_file_id?: string | null;
  self_intro?: string | null;
};

test.skip(({ browserName }) => browserName !== 'chromium', '匹配态 e2e 只在 Chromium 上跑');

function skill(name: string, quote: string, type: Evidence['type'], ref: string): Skill {
  return {
    name,
    level: quote ? 'mastered' : 'gap',
    evidence: quote ? [{ type, ref_id: ref, quote }] : [],
  };
}

function matchOf(cardId: string, scenario: Scenario): Match | null {
  const ref = cardId;
  if (scenario === 'pending') return null;
  if (scenario === 'none') {
    return {
      score: null,
      confidence: null,
      basis: 'none',
      strengths: [],
      improvements: [],
      skills: [],
    };
  }
  if (scenario === 'self') {
    return {
      score: 58,
      confidence: 'low',
      basis: 'self',
      strengths: ['自述里提到相关经历'],
      improvements: [],
      skills: [skill('自述经历', '做过离线数仓', 'self', ref)],
    };
  }
  if (scenario === 'kb') {
    return {
      score: 64,
      confidence: 'low',
      basis: 'kb',
      strengths: ['知识库里有数仓笔记'],
      improvements: [],
      skills: [skill('Hive', '数仓分层笔记', 'entry', ref)],
    };
  }
  if (scenario === 'low') {
    return {
      score: 80,
      confidence: 'low',
      basis: 'resume',
      strengths: ['离线开发'],
      improvements: [],
      skills: [
        skill('Hive', '熟悉 Hive SQL', 'resume', ref),
        skill('Spark', 'Spark 离线开发', 'resume', ref),
        { name: '沟通', level: 'gap', evidence: [] },
      ],
    };
  }
  return {
    score: 86,
    confidence: 'normal',
    basis: 'resume',
    strengths: ['Hive 与离线开发'],
    improvements: [],
    skills: [
      skill('Hive', '熟悉 Hive SQL', 'resume', ref),
      skill('Spark', 'Spark 离线开发', 'resume', ref),
      skill('指标口径', '指标口径治理', 'resume', ref),
    ],
  };
}

function buildCard(id: string, input: JobInput, scenario: Scenario): Card {
  const now = new Date().toISOString();
  const match = matchOf(id, scenario);
  const pending = scenario === 'pending';
  const ready = !pending;
  return {
    id,
    title: input.title?.trim() || '未命名',
    company: input.company ?? null,
    has_resume: scenario === 'high' || scenario === 'low' || pending,
    analyze_status: ready ? 'ready' : 'none',
    step_status: ready
      ? { breakdown: 'ok', match: 'ok', plan: 'ok' }
      : { breakdown: 'pending', match: 'pending', plan: 'pending' },
    questions_status: 'none',
    match_score: match?.score ?? null,
    match_basis: match?.basis ?? null,
    confidence:
      match?.basis === 'resume'
        ? match.confidence
        : match?.basis === 'kb' || match?.basis === 'self'
          ? 'low'
          : null,
    progress: ready ? 50 : 0,
    phase: 'done',
    updated_at: now,
    created_at: now,
    jd_text: input.jd_text ?? JD,
    jd_file_id: null,
    resume_file_id: scenario === 'high' || scenario === 'low' || pending ? id : null,
    j14_free_regen_used: false,
    redact_status: pending ? 'pending' : null,
    redact_fail_reason: null,
    self_intro: input.self_intro ?? null,
    stale: false,
    last_error: null,
    breakdown: null,
    plan: null,
    match,
    generic_questions: false,
    questions: null,
    notice: null,
  };
}

function summary(card: Card) {
  return {
    id: card.id,
    phase: card.phase,
    title: card.title,
    company: card.company,
    has_resume: card.has_resume,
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

function fulfill(route: Route, status: number, body: unknown, scenario: string) {
  return route.fulfill({
    status,
    contentType: 'application/json',
    headers: { 'x-e2e-injected': scenario },
    body: JSON.stringify(body),
  });
}

const SCENARIOS = new Set<string>(['self', 'kb', 'none', 'high', 'low', 'pending']);

function asScenario(value: string | undefined): Scenario {
  return value && SCENARIOS.has(value) ? (value as Scenario) : 'none';
}

type Gate = { modelPosts: string[] };

/**
 * MSW 的 service worker 会吞掉 /api/v1，page.route 看不见。
 * 页面把岗位卡改写到 /e2e-api，MSW 没有这条路由就会放行。
 * page.route 注入场景；service worker 自己发出的放行请求由 context.route 接同一份处理。
 */
async function install(page: Page): Promise<Gate> {
  const gate: Gate = { modelPosts: [] };
  const cards = new Map<string, Card>();
  await page.addInitScript(() => {
    const posts: string[] = [];
    (window as unknown as { __e2eModelPosts: string[] }).__e2eModelPosts = posts;
    const orig = window.fetch.bind(window);
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const url = new URL(raw, location.origin);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      if (
        method === 'POST' &&
        /^\/api\/v1\/job-cards\/[^/]+\/(breakdown|match)$/.test(url.pathname)
      ) {
        posts.push(url.pathname);
      }
      if (!url.pathname.startsWith('/api/v1/job-cards')) return orig(input, init);
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      headers.set('x-e2e-route', '1');
      const scenario = sessionStorage.getItem('e2e-match-scenario');
      if (scenario) headers.set('x-e2e-scenario', scenario);
      const next = `/e2e-api${url.pathname.slice('/api/v1'.length)}${url.search}`;
      return orig(next, { ...init, headers });
    };
  });
  const onJobCard = async (route: Route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const prefix = '/e2e-api/job-cards';
    const tail = path === prefix ? [] : path.slice(prefix.length + 1).split('/');
    const scenario = asScenario(req.headers()['x-e2e-scenario']);
    const method = req.method();
    const id = tail[0] ?? '';
    const action = tail[1] ?? '';
    if (method === 'POST' && (action === 'breakdown' || action === 'match')) {
      gate.modelPosts.push(path);
      await fulfill(
        route,
        409,
        {
          code: 'STATE_CONFLICT',
          message: 'pending',
          details: { reason: 'redacting' },
        },
        scenario,
      );
      return;
    }
    if (method === 'GET' && tail.length === 0) {
      const items = [...cards.values()]
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
        .map(summary);
      await fulfill(route, 200, { items, next_cursor: null }, scenario);
      return;
    }
    if (method === 'POST' && tail.length === 0) {
      const input = req.postDataJSON() as JobInput;
      const card = buildCard(crypto.randomUUID(), input, scenario);
      cards.set(card.id, card);
      await fulfill(route, 201, card, scenario);
      return;
    }
    const card = cards.get(id);
    if (!card) {
      await fulfill(route, 404, { code: 'NOT_FOUND', message: 'not found' }, scenario);
      return;
    }
    if (method === 'GET' && tail.length === 1) {
      await fulfill(route, 200, card, scenario);
      return;
    }
    if (method === 'PATCH' && tail.length === 1) {
      const input = req.postDataJSON() as JobInput;
      const next = buildCard(card.id, { ...card, ...input }, scenario);
      cards.set(card.id, next);
      await fulfill(route, 200, next, scenario);
      return;
    }
    await fulfill(route, 404, { code: 'NOT_FOUND', message: 'not found' }, scenario);
  };
  const pattern = /\/e2e-api\/job-cards(?:[/?]|$)/;
  await page.route(pattern, onJobCard);
  await page.context().route(pattern, onJobCard);
  return gate;
}

async function modelPosts(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __e2eModelPosts: string[] }).__e2eModelPosts);
}

async function openPrep(page: Page) {
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '面试准备' })
    .click();
  await expect(page).toHaveURL(/\/prep$/);
  await expect(page.getByRole('button', { name: '新建岗位卡' }).first()).toBeVisible();
}

async function createCard(page: Page, scenario: Scenario, title: string, selfIntro?: string) {
  await page.evaluate((name) => sessionStorage.setItem('e2e-match-scenario', name), scenario);
  const saved = page.waitForResponse(
    (res) =>
      res.request().method() === 'POST' &&
      /\/(?:api\/v1|e2e-api)\/job-cards$/.test(new URL(res.url()).pathname) &&
      res.headers()['x-e2e-injected'] === scenario,
  );
  await page.getByRole('button', { name: '新建岗位卡' }).first().click();
  const dialog = page.getByRole('dialog', { name: '新建岗位卡' });
  await dialog.getByRole('textbox', { name: '岗位名' }).fill(title);
  await dialog.getByRole('textbox', { name: '公司' }).fill('示例公司');
  await dialog.getByRole('textbox', { name: 'JD' }).fill(JD);
  if (selfIntro) await dialog.getByRole('textbox', { name: '自述' }).fill(selfIntro);
  await dialog.getByRole('button', { name: '保存并解析' }).click();
  await saved;
  await expect(dialog).toBeHidden();
  await expect(page.getByText(`面试准备 · ${title}`)).toBeVisible();
}

async function openMatch(page: Page) {
  await page.getByRole('link', { name: '1c 简历匹配度' }).click();
  await expect(page).toHaveURL(/\/prep\/match$/);
  await expect(page.getByTestId('match-panel')).toBeVisible();
}

function copyLine(root: Page | Locator, key: string) {
  return root.locator(`[data-copy-key="${key}"]`);
}

test.describe('无简历与低置信匹配态', () => {
  let gate: Gate;

  test.beforeEach(async ({ page }) => {
    gate = await install(page);
    await loginOnboarded(page);
    await openPrep(page);
  });

  test('AC-09-5a 无简历出分只带 prep.match_no_resume', async ({ page }) => {
    await createCard(page, 'self', '自述匹配', '做过离线数仓和指标口径');
    await openMatch(page);
    const panel = page.getByTestId('match-panel');
    await expect(panel.getByTestId('match-score')).toHaveText('58/100');
    await expect(copyLine(panel, 'prep.match_no_resume')).toHaveText(COPY['prep.match_no_resume']);
    await expect(panel.locator('[data-cell="J1"]')).toBeVisible();
    await expect(copyLine(panel, 'prep.match_low_conf')).toHaveCount(0);
    await expect(panel.locator('[data-pose]')).toHaveCount(0);

    await createCard(page, 'kb', '知识库匹配');
    await openMatch(page);
    await expect(panel.getByTestId('match-score')).toHaveText('64/100');
    await expect(copyLine(panel, 'prep.match_no_resume')).toHaveText(COPY['prep.match_no_resume']);
    await expect(copyLine(panel, 'prep.match_low_conf')).toHaveCount(0);
    await expect(panel.locator('[data-pose]')).toHaveCount(0);
  });

  test('AC-09-5b 显示 prep.upload_resume_cta，点击打开简历区', async ({ page }) => {
    await createCard(page, 'self', '上传简历', '做过离线数仓和指标口径');
    await openMatch(page);
    const cta = page.getByRole('button', { name: COPY['prep.upload_resume_cta'] });
    await expect(cta).toBeVisible();
    await expect(cta).toHaveText(COPY['prep.upload_resume_cta']);
    await cta.click();
    // 卡已经存在，CTA 打开的是这张卡的编辑弹窗，焦点落在简历区。字段与新建弹窗相同。
    const dialog = page.getByRole('dialog', { name: '编辑岗位卡' });
    await expect(dialog.getByTestId('resume-field')).toBeVisible();
    await expect(dialog.getByRole('combobox', { name: '已有简历' })).toBeFocused();
    // data-copy-key 在上传区和附录 F 的外层。文案在里面的段落，旁边还有按钮名。
    await expect(copyLine(dialog, 'prep.upload_hint')).toContainText(COPY['prep.upload_hint']);
  });

  test('AC-09-6 无简历无命中无自述不出分', async ({ page }) => {
    await createCard(page, 'none', '没有依据');
    await openMatch(page);
    const panel = page.getByTestId('match-panel');
    await expect(panel.locator('[data-cell="J2"]')).toBeVisible();
    await expect(copyLine(panel, 'prep.match_guide')).toHaveText(COPY['prep.match_guide']);
    await expect(panel.getByTestId('match-score')).toHaveCount(0);
    await expect(panel.getByText(/\d+\/100/)).toHaveCount(0);
    await expect(copyLine(panel, 'prep.match_no_resume')).toHaveCount(0);
    await expect(copyLine(panel, 'prep.match_low_conf')).toHaveCount(0);
    await expect(panel.locator('[data-pose]')).toHaveCount(0);
  });

  test('AC-09-22 分数不低于 80 且证据够 3 条时 J7 data-pose=happy', async ({ page }) => {
    await createCard(page, 'high', '高分匹配');
    await openMatch(page);
    const panel = page.getByTestId('match-panel');
    await expect(panel.getByTestId('match-score')).toHaveText('86/100');
    const j7 = panel.locator('[data-cell="J7"]');
    await expect(j7).toBeVisible();
    await expect(j7.locator('[data-pose="happy"]')).toBeVisible();
    await expect(copyLine(j7, 'prep.match_high')).toHaveText(COPY['prep.match_high']);
    await expect(copyLine(panel, 'prep.match_low_conf')).toHaveCount(0);
  });

  test('AC-09-22 有效证据少于 3 条时显示 prep.match_low_conf', async ({ page }) => {
    await createCard(page, 'low', '证据不足');
    await openMatch(page);
    const panel = page.getByTestId('match-panel');
    const score = panel.getByTestId('match-score');
    await expect(score).toHaveText('80/100');
    await expect(score).toHaveAttribute('data-low', 'true');
    const low = panel.locator('[data-cell="J12"]');
    await expect(low).toHaveAttribute('data-copy-key', 'prep.match_low_conf');
    await expect(low).toHaveText(COPY['prep.match_low_conf']);
    await expect(panel.locator('[data-cell="J7"]')).toHaveCount(0);
    await expect(panel.locator('[data-pose]')).toHaveCount(0);
  });

  test('AC-09-30 redact_status=pending 显示 prep.resume_pending，不请求模型不扣次', async ({
    page,
  }) => {
    await createCard(page, 'pending', '脱敏未完成');
    const pending = page.locator('[data-cell="J17"][data-copy-key="prep.resume_pending"]');
    await expect(pending).toBeVisible();
    await expect(pending).toHaveText(COPY['prep.resume_pending']);
    const quota = page.getByTestId('quota-left');
    await expect(quota).toHaveText(/岗位解析今日剩 \d+\/\d+/);
    const before = await quota.textContent();
    const generate = page.getByTestId('generate');
    await expect(generate).toBeDisabled();
    await generate.click({ force: true });
    await page.waitForTimeout(800);
    expect(await modelPosts(page)).toEqual([]);
    expect(gate.modelPosts).toEqual([]);
    await expect(quota).toHaveText(before ?? '');
  });
});
