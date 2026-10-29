/**
 * T50-04：匹配边界展示。浏览器 MSW，只在 Chromium 上跑。
 * 直调接口用 page.evaluate(fetch)。Playwright 的 request 不经过 MSW。
 * MSW 的 service worker 先回答，page.route 看不到这些请求。
 * 要改写的详情 GET 带上 Accept: msw/passthrough，worker 才会放行到网络。
 * 放行后的请求来自 service worker，只进 context.route。
 * page.route 挂同一份处理，留给没被 worker 接住的请求。
 * 不改 web/src，不加可见文案。
 */
import { expect, test, type Page, type Route } from '@playwright/test';
import { COPY } from '@/lib/generated/error-map';
import { loginOnboarded } from './helpers/login';

test.skip(({ browserName }) => browserName !== 'chromium', '匹配边界 e2e 只在 Chromium 上跑');

const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );
const RESUME = '熟悉 Hive SQL 与 Spark 离线开发，做过指标口径治理。';
const SELF = '做过离线数仓和指标口径治理';
/** 简历原文里有的片段。默认 mock 也会带这句。 */
const RESUME_QUOTE = '熟悉 Hive SQL';
/** 自述原文里有的片段。 */
const SELF_QUOTE = '做过离线数仓';
/** 不在简历、自述或条目原文里。服务端会丢掉这条证据。 */
const BAD_QUOTE = '这段完全是模型编造的项目经历';
/**
 * §4.6 重算值，与 web/tests/server/prep/match.test.ts 的 AC-09-18 相同。
 * Hive 40×掌握×简历 + 沟通 30×部分×自述 = 52。Spark 的 quote 被丢掉后是 0。
 * 模型原分 99，空知识库有简历时 mock 默认 86。页面只显示接口给的数。
 */
const RECALC_SCORE = 52;
const DETAIL = /^\/api\/v1\/job-cards\/[0-9a-f-]{36}$/i;
const FLAG = 'e2e-match-edge';

type Evidence = { type?: string; ref_id?: string; quote?: string };
type Skill = { name?: string; level?: string; evidence?: Evidence[] };
type Card = {
  id?: string;
  has_resume?: boolean;
  analyze_status?: string;
  resume_file_id?: string | null;
  self_intro?: string | null;
  match_score?: number | null;
  match_basis?: string | null;
  confidence?: string | null;
  match?: {
    score?: number | null;
    basis?: string;
    confidence?: string | null;
    strengths?: string[];
    improvements?: string[];
    skills?: Skill[];
  } | null;
};

type Ready = {
  card: Card;
  entryIds: string[];
  spaceCounts: number[];
};

let injected: Card | null = null;

function recalculated(card: Card): Card {
  const ref = card.resume_file_id || card.id || '';
  return {
    ...card,
    match_score: RECALC_SCORE,
    match_basis: 'resume',
    confidence: 'low',
    match: {
      score: RECALC_SCORE,
      confidence: 'low',
      basis: 'resume',
      strengths: ['Hive'],
      improvements: ['Spark', '沟通'],
      skills: [
        {
          name: 'Hive',
          level: 'mastered',
          evidence: [{ type: 'resume', ref_id: ref, quote: RESUME_QUOTE }],
        },
        { name: 'Spark', level: 'gap', evidence: [] },
        {
          name: '沟通',
          level: 'partial',
          evidence: [{ type: 'self', ref_id: card.id || '', quote: SELF_QUOTE }],
        },
      ],
    },
  };
}

async function fulfillDetail(route: Route) {
  const req = route.request();
  const path = new URL(req.url()).pathname;
  if (req.method() === 'GET' && DETAIL.test(path) && injected) {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(recalculated(injected)),
    });
    return;
  }
  await route.continue();
}

/** 同一份改写挂在 page 和 context 上。worker 放行的请求只走 context。 */
async function installEdgeRoute(page: Page) {
  await page.route('**/api/v1/job-cards/**', fulfillDetail);
  await page.context().route('**/api/v1/job-cards/**', fulfillDetail);
}

async function installFetch(page: Page) {
  await page.addInitScript((flag: string) => {
    const orig = window.fetch.bind(window);
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      const detail = /\/api\/v1\/job-cards\/[0-9a-f-]{36}$/i.test(url.split('?')[0] ?? url);
      if (sessionStorage.getItem(flag) !== 'recalc' || method !== 'GET' || !detail) {
        return orig(input, init);
      }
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
  }, FLAG);
}

async function readyCard(
  page: Page,
  input: { jd: string; resume: string; selfIntro: string | null },
): Promise<Ready> {
  return page.evaluate(async (input) => {
    async function api(path: string, init?: RequestInit) {
      const res = await fetch(`/api/v1${path}`, { credentials: 'same-origin', ...init });
      const text = await res.text();
      if (!res.ok) throw new Error(`${init?.method ?? 'GET'} ${path} ${res.status}`);
      return text ? (JSON.parse(text) as unknown) : null;
    }
    const listed = (await api('/entries?limit=20')) as { items?: { id?: string }[] };
    const entryIds = (listed.items ?? []).map((item) => item.id).filter((id): id is string => !!id);
    for (const id of entryIds) {
      const res = await fetch(`/api/v1/entries/${id}`, {
        method: 'DELETE',
        credentials: 'same-origin',
      });
      if (!res.ok) throw new Error(`DELETE /entries/${id} ${res.status}`);
    }
    const again = (await api('/entries?limit=20')) as { items?: { id?: string }[] };
    const left = (again.items ?? []).map((item) => item.id).filter((id): id is string => !!id);
    const spaces = (await api('/spaces')) as { entry_count?: number }[];
    const fd = new FormData();
    fd.set('purpose', 'resume');
    fd.set('file', new File([input.resume], 'cv.txt', { type: 'text/plain' }));
    const uploaded = (await api('/files', { method: 'POST', body: fd })) as { id?: string };
    if (!uploaded.id) throw new Error('POST /files 没有 id');
    const created = (await api('/job-cards', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: '数据开发',
        company: '示例公司',
        jd_text: input.jd,
        resume_file_id: uploaded.id,
        ...(input.selfIntro ? { self_intro: input.selfIntro } : {}),
      }),
    })) as { id?: string };
    if (!created.id) throw new Error('POST /job-cards 没有 id');
    await api(`/job-cards/${created.id}/breakdown`, { method: 'POST' });
    let card: Ready['card'] | null = null;
    for (let i = 0; i < 12; i++) {
      card = (await api(`/job-cards/${created.id}`)) as Ready['card'];
      if (card.analyze_status === 'ready' || card.analyze_status === 'failed') break;
    }
    sessionStorage.setItem('laoji.prep.card', created.id);
    return {
      card: card ?? {},
      entryIds: left,
      spaceCounts: (Array.isArray(spaces) ? spaces : []).map((space) => space.entry_count ?? 0),
    };
  }, input);
}

async function openMatch(page: Page) {
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '面试准备' })
    .click();
  await expect(page.getByTestId('prep-app')).toBeVisible();
  await expect(page.getByTestId('tab-match')).toBeVisible();
  await page.getByTestId('tab-match').click();
  await expect(page).toHaveURL(/\/prep\/match$/);
  await expect(page.getByTestId('match-panel')).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  injected = null;
  await installFetch(page);
  await installEdgeRoute(page);
  await loginOnboarded(page);
});

test('AC-09-4 有简历且知识库为空时匹配仍出，证据没有知识库条目', async ({ page }) => {
  const ready = await readyCard(page, { jd: JD, resume: RESUME, selfIntro: null });
  expect(ready.entryIds).toEqual([]);
  expect(ready.spaceCounts.every((count) => count === 0)).toBe(true);
  expect(ready.card.has_resume).toBe(true);
  expect(ready.card.analyze_status).toBe('ready');
  expect(ready.card.match_basis).toBe('resume');
  expect(ready.card.match?.basis).toBe('resume');
  expect(ready.card.match?.score).toBe(86);
  const skills = ready.card.match?.skills ?? [];
  expect(skills.length).toBeGreaterThan(0);
  for (const skill of skills) {
    const evidence = skill.evidence ?? [];
    expect(evidence.length).toBeGreaterThan(0);
    for (const ev of evidence) expect(ev.type).toBe('resume');
  }
  expect(JSON.stringify(ready.card.match)).not.toContain('"entry"');
  expect(JSON.stringify(ready.card.match)).not.toContain('00000000-0000-4000-8000-0000000000e1');

  await openMatch(page);
  const panel = page.getByTestId('match-panel');
  const score = page.getByTestId('match-score');
  await expect(score).toHaveText('86/100');
  await expect(score).toHaveAttribute('data-low', 'false');
  await expect(panel.getByRole('heading', { name: '简历匹配度' })).toBeVisible();
  await expect(panel).toContainText('主要依据 JD + 简历');
  const chips = panel.getByTestId('evidence');
  await expect(chips).toHaveCount(3);
  const texts = await chips.allTextContents();
  expect(texts.every((text) => text.trim().startsWith('简历'))).toBe(true);
  expect(texts.join('')).toContain(RESUME_QUOTE);
  expect(texts.join('')).not.toContain('条目');
  expect(texts.join('')).not.toContain('自述');
  await expect(panel.locator('[data-copy-key="prep.no_evidence"]')).toHaveCount(0);
  await expect(panel.locator('[data-copy-key="prep.match_guide"]')).toHaveCount(0);
  await expect(panel.locator('[data-copy-key="prep.match_no_resume"]')).toHaveCount(0);
  await expect(panel.locator('[data-cell="J1"]')).toHaveCount(0);
  await expect(panel).not.toContainText('星型模型和雪花模型的区别');
  await expect(panel).not.toContainText('00000000-0000-4000-8000-0000000000e1');
  const hrefs = await panel
    .locator('a')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('href') ?? ''));
  expect(hrefs.some((href) => href.includes('/knowledge/entries/'))).toBe(false);
});

test('AC-09-18 quote 不在原文时该证据不显示，技能为缺口，分数是重算值', async ({ page }) => {
  expect(RESUME.includes(BAD_QUOTE)).toBe(false);
  expect(SELF.includes(BAD_QUOTE)).toBe(false);
  expect(RESUME.includes(RESUME_QUOTE)).toBe(true);
  expect(SELF.includes(SELF_QUOTE)).toBe(true);

  const ready = await readyCard(page, { jd: JD, resume: RESUME, selfIntro: SELF });
  expect(ready.card.analyze_status).toBe('ready');
  expect(ready.card.match?.score).toBe(86);
  expect(ready.card.self_intro ?? '').toContain(SELF_QUOTE);
  injected = ready.card;

  const seen = await page.evaluate(async (flag) => {
    sessionStorage.setItem(flag, 'recalc');
    const id = sessionStorage.getItem('laoji.prep.card');
    const res = await fetch(`/api/v1/job-cards/${id}`, { credentials: 'same-origin' });
    const text = await res.text();
    return { status: res.status, text };
  }, FLAG);
  expect(seen.status).toBe(200);
  const body = JSON.parse(seen.text) as Card;
  expect(body.match?.score).toBe(RECALC_SCORE);
  expect(body.match_score).toBe(RECALC_SCORE);
  expect(seen.text).not.toContain(BAD_QUOTE);
  expect(body.match?.score).not.toBe(86);
  expect(body.match?.score).not.toBe(99);
  const spark = body.match?.skills?.find((skill) => skill.name === 'Spark');
  expect(spark?.level).toBe('gap');
  expect(spark?.evidence ?? []).toEqual([]);

  await openMatch(page);
  const panel = page.getByTestId('match-panel');
  const score = page.getByTestId('match-score');
  await expect(score).toHaveText(`${body.match?.score}/100`);
  await expect(score).toHaveAttribute('data-low', 'true');
  await expect(panel.locator('[data-copy-key="prep.match_low_conf"]')).toHaveText(
    COPY['prep.match_low_conf'],
  );
  await expect(panel).not.toContainText(BAD_QUOTE);
  await expect(panel).not.toContainText('Spark 离线开发');
  await expect(panel).not.toContainText('86/100');
  await expect(panel).not.toContainText('99/100');

  const skills = panel.getByTestId('skills');
  const hive = skills.locator('li', { hasText: 'Hive' });
  await expect(hive.getByTestId('evidence')).toContainText(`简历 ${RESUME_QUOTE}`);
  await expect(hive.locator('[data-copy-key="prep.no_evidence"]')).toHaveCount(0);

  const gap = skills.locator('li', { hasText: 'Spark' });
  await expect(gap).toContainText('缺口');
  await expect(gap.getByTestId('evidence')).toHaveCount(0);
  await expect(gap.locator('[data-copy-key="prep.no_evidence"]')).toHaveText(
    COPY['prep.no_evidence'],
  );

  const talk = skills.locator('li', { hasText: '沟通' });
  await expect(talk.getByTestId('evidence')).toContainText(`自述 ${SELF_QUOTE}`);
  await expect(talk.locator('[data-copy-key="prep.no_evidence"]')).toHaveCount(0);
  await expect(skills.getByTestId('evidence')).toHaveCount(2);
  const chipText = (await skills.getByTestId('evidence').allTextContents()).join('');
  expect(chipText).not.toContain('条目');
});
