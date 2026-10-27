// @vitest-environment jsdom
/**
 * AC-09-14（PRD v2.7 §3 F09，prep-01 / prep-02）。
 * 岗位解析完成后，AnalysisView 渲染真相局（优势、挑战、避雷建议）；
 * MatchView 渲染策略卡（标题、为何、行动、追问）。
 * 附录 F 没有这两段的 key，标题沿用「岗位拆解 / 匹配优势」这种可见文案，不新增 copy key。
 * feature_p1_1b_enabled 不在 GET /config/public（openapi）。开关关闭时接口不返回真相局，
 * 本文件只渲染视图，不测后端生成。和 PRD 不一致时用 it.fails 锁住，不改产品代码。
 */
import { cleanup, within, type RenderResult } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { AnalysisView } from '@/components/prep/AnalysisView';
import { MatchView } from '@/components/prep/MatchView';
import { request } from '@/lib/api/client';
import { isJobCardInFlight } from '@/lib/api/hooks';
import type { PrepCard } from '@/lib/prep/types';
import { mockPrep } from '@/mocks/fe-a-prep';
import { renderWithProviders } from './render-with-providers';

vi.mock('next/navigation', () => ({
  usePathname: () => '/prep',
  useRouter: () => ({ replace: () => {}, push: () => {}, refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children?: ReactNode;
  } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );

/** 真相局 / 策略卡的空标题。不把「匹配优势」「岗位拆解」算进去。 */
const EMPTY_LABEL =
  /^(优势\s*✓?|挑战\s*⚠?|避雷建议|避雷|真相局|岗位真相局|为何|行动|追问|模拟追问|面试策略|策略卡|标题)$/;

afterEach(() => {
  cleanup();
});

function renderAnalysis(card: PrepCard) {
  return renderWithProviders(<AnalysisView card={card} />);
}

function renderMatch(card: PrepCard) {
  return renderWithProviders(
    <MatchView card={card} onUpload={() => {}} onToggle={async () => {}} />,
  );
}

function headingNodes(container: HTMLElement) {
  return within(container).queryAllByRole('heading');
}

/** 标题后面、下一个标题之前没有正文，就算空标题。 */
function bodyAfter(el: HTMLElement) {
  const bits: string[] = [];
  let node = el.nextElementSibling;
  while (node && !/^H[1-6]$/.test(node.tagName)) {
    bits.push(node.textContent ?? '');
    node = node.nextElementSibling;
  }
  return bits.join('').replace(/\s+/g, '').trim();
}

function emptyLabels(container: HTMLElement) {
  return headingNodes(container)
    .filter((el) => EMPTY_LABEL.test((el.textContent ?? '').replace(/\s+/g, ' ').trim()))
    .filter((el) => bodyAfter(el).length === 0)
    .map((el) => (el.textContent ?? '').trim());
}

async function poll(id: string) {
  let card!: PrepCard;
  for (let i = 0; i < 12; i++) {
    card = await request<PrepCard>('get', '/job-cards/{jobCardId}', { params: { jobCardId: id } });
    if (!isJobCardInFlight(card)) return card;
  }
  return card;
}

/** 走现有 mock 跑完岗位解析。p1b / p1d 对应 feature_p1_1b_enabled / feature_p1_1d_enabled。 */
async function ready(features: { p1b?: boolean; p1d?: boolean }) {
  mockPrep.setFeatures(features);
  const created = await request<PrepCard>('post', '/job-cards', {
    body: { title: '数据开发', jd_text: JD },
  });
  await request('post', '/job-cards/{jobCardId}/breakdown', {
    params: { jobCardId: created.id! },
  });
  const card = await poll(created.id!);
  expect(card.analyze_status).toBe('ready');
  return card;
}

function shell(over: Partial<PrepCard> = {}): PrepCard {
  return {
    id: '00000000-0000-4000-8000-000000000014',
    title: '数据开发',
    phase: 'done',
    analyze_status: 'ready',
    progress: 100,
    breakdown: {
      summary: '这个岗位要做离线数仓、任务开发和指标口径。',
      skills: [{ name: 'Hive', kind: 'hard', weight: 30 }],
      career_paths: [{ track: 'tech_expert', desc: '深耕计算引擎' }],
    },
    plan: { checklist: [] },
    ...over,
  };
}

function expectTruthCopy(view: RenderResult, card: PrepCard) {
  const truth = card.breakdown?.truth;
  const root = view.container;
  expect(within(root).getByRole('heading', { name: /真相局/ })).toBeTruthy();
  const text = root.textContent ?? '';
  for (const line of truth?.strengths ?? []) expect(text).toContain(line);
  for (const line of truth?.challenges ?? []) expect(text).toContain(line);
  expect(text).toContain(truth?.advice ?? '');
  expect(text).toMatch(/优势/);
  expect(text).toMatch(/挑战/);
  expect(text).toMatch(/避雷/);
}

describe('AC-09-14 真相局与策略卡', () => {
  it.fails('AC-09-14 岗位解析完成时真相局含优势、挑战和避雷建议', async () => {
    // DEFECT: AnalysisView 拿到 breakdown.truth 后不渲染真相局的优势、挑战、避雷建议（PRD v2.7 §3 F09 1b，prep-01）。
    const card = await ready({ p1b: true, p1d: true });
    const truth = card.breakdown?.truth;
    expect(truth?.strengths?.length).toBeGreaterThan(0);
    expect(truth?.challenges?.length).toBeGreaterThan(0);
    expect(truth?.advice).toBeTruthy();
    expectTruthCopy(renderAnalysis(card), card);
  });

  it.fails('AC-09-14 策略卡含标题、为何、行动和追问', async () => {
    // DEFECT: MatchView 拿到 plan.strategy 后不渲染策略卡的标题、为何、行动、追问（PRD v2.7 §3 F09 1d，prep-02）。
    const card = await ready({ p1b: true, p1d: true });
    const items = card.plan?.strategy ?? [];
    expect(items.length).toBeGreaterThan(0);
    const shown: PrepCard = { ...card, plan: { ...card.plan, checklist: [], strategy: items } };
    const root = renderMatch(shown).container;
    const text = root.textContent ?? '';
    expect(within(root).getByRole('heading', { name: /策略/ })).toBeTruthy();
    for (const item of items) {
      expect(item.title).toBeTruthy();
      expect(item.why).toBeTruthy();
      expect(item.action).toBeTruthy();
      expect(item.follow_up).toBeTruthy();
      expect(text).toContain(item.title!);
      expect(text).toContain(item.why!);
      expect(text).toContain(item.action!);
      expect(text).toContain(item.follow_up!);
    }
    expect(text).toMatch(/为何/);
    expect(text).toMatch(/行动/);
    expect(text).toMatch(/追问/);
  });

  it('AC-09-14 缺失字段不崩溃，也不渲染空标题', () => {
    const blanks = [
      shell({
        breakdown: {
          summary: '这个岗位要做离线数仓、任务开发和指标口径。',
          skills: [],
          career_paths: [],
          truth: { strengths: [], challenges: [], advice: '' },
        },
        plan: { checklist: [], strategy: [{}, { title: '', why: '', action: ' ', follow_up: '' }] },
      }),
      shell({
        breakdown: {
          summary: '这个岗位要做离线数仓、任务开发和指标口径。',
          truth: {},
        },
        plan: { checklist: [] },
      }),
      shell({ breakdown: { summary: '只有一句拆解。' }, plan: null }),
    ];
    for (const card of blanks) {
      const analysis = renderAnalysis(card);
      expect(analysis.container.textContent ?? '').toContain(card.breakdown?.summary ?? '');
      expect(emptyLabels(analysis.container)).toEqual([]);
      analysis.unmount();
      const match = renderMatch(card);
      expect(match.container.querySelector('[data-testid="match-panel"]')).toBeTruthy();
      expect(emptyLabels(match.container)).toEqual([]);
      match.unmount();
    }
  });

  it('AC-09-14 feature_p1_1b_enabled=false 时前端不渲染真相局', async () => {
    const card = await ready({ p1b: false, p1d: true });
    expect(card.breakdown?.summary).toBeTruthy();
    expect(card.breakdown?.truth).toBeUndefined();
    const root = renderAnalysis(card).container;
    expect(root.querySelector('[data-testid="breakdown"]')).toBeTruthy();
    expect(root.textContent ?? '').toContain(card.breakdown!.summary!);
    expect(within(root).queryByRole('heading', { name: /真相局/ })).toBeNull();
    expect(root.textContent ?? '').not.toMatch(/优势|挑战|避雷/);
    expect(root.textContent ?? '').not.toContain('即将开放');
    expect(emptyLabels(root)).toEqual([]);
  });

  it.fails('AC-09-14 只带回部分字段时显示已有内容且不渲染空标题', () => {
    // DEFECT: 只带回优势、标题、为何时，AnalysisView / MatchView 不显示这些已有内容（空的挑战、避雷、行动、追问本来就不该出标题）。
    const card = shell({
      breakdown: {
        summary: '这个岗位要做离线数仓、任务开发和指标口径。',
        skills: [{ name: 'Hive', kind: 'hard', weight: 30 }],
        truth: { strengths: ['只剩离线数仓经验'] },
      },
      plan: { checklist: [], strategy: [{ title: '只讲指标', why: '岗位看口径' }] },
    });
    const analysis = renderAnalysis(card);
    const analysisText = analysis.container.textContent ?? '';
    expect(analysisText).toContain('只剩离线数仓经验');
    expect(analysisText).toMatch(/优势/);
    expect(emptyLabels(analysis.container)).toEqual([]);
    const names = headingNodes(analysis.container).map((el) => (el.textContent ?? '').trim());
    expect(
      names.filter((name) => name === '挑战' || name === '避雷建议' || name === '避雷'),
    ).toEqual([]);
    const match = renderMatch(card);
    const matchText = match.container.textContent ?? '';
    expect(matchText).toContain('只讲指标');
    expect(matchText).toContain('岗位看口径');
    expect(matchText).toMatch(/为何/);
    expect(emptyLabels(match.container)).toEqual([]);
  });
});
