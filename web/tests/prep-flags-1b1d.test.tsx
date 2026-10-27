// @vitest-environment jsdom
/**
 * AC-09-42（MSW，2×2）。
 * feature_p1_1b_enabled=false：响应没有 breakdown.truth（岗位真相局）。
 * feature_p1_1d_enabled=false：响应没有 plan.strategy（匹配页上的面试策略段）。
 * 另一项为 true 时该段照常返回。P0 的匹配度（match）和备战清单两种组合都返回。
 * 关闭的段在岗位解析页、匹配页上没有标题，也没有「即将开放」占位或空标题。
 * 模型 prompt 与输出 schema 要等岗位解析后端，本文件不覆盖。
 * mock 若未按开关裁掉段落，改用 it.fails 并在断言旁写 DEFECT，不改产品代码。
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrepApp } from '@/components/prep/PrepApp';
import { ToastProvider } from '@/components/ui/Toast';
import { rawFetch, request } from '@/lib/api/client';
import { isJobCardInFlight, makeQueryClient } from '@/lib/api/hooks';
import type { PrepCard } from '@/lib/prep/types';
import { mockPrep } from '@/mocks/fe-a-prep';

vi.mock('next/navigation', () => ({
  usePathname: () => '/prep',
  useRouter: () => ({ replace: () => {}, push: () => {}, refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(),
  redirect: (url: string) => {
    const err = new Error('NEXT_REDIRECT');
    (err as Error & { digest: string }).digest = `NEXT_REDIRECT;replace;${url};307;`;
    throw err;
  },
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

const TRUTH = {
  strengths: ['有离线数仓经验'],
  challenges: ['业务口径变化快'],
  advice: '先把指标定义写清楚再谈优化',
};
const STRATEGY = [
  {
    title: '用项目讲指标',
    why: '岗位强调口径',
    action: '去补笔记',
    follow_up: '如果口径冲突你怎么处理',
  },
];
const TRUTH_COPY = [TRUTH.strengths[0], TRUTH.challenges[0], TRUTH.advice];
const STRATEGY_COPY = [STRATEGY[0].title, STRATEGY[0].why, STRATEGY[0].follow_up];

const COMBOS = [
  { p1b: false, p1d: false },
  { p1b: false, p1d: true },
  { p1b: true, p1d: false },
  { p1b: true, p1d: true },
] as const;

function renderApp(ui: ReactElement) {
  const qc = makeQueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <ToastProvider>{ui}</ToastProvider>
    </QueryClientProvider>,
  );
}

async function analyze(title: string) {
  const seeded = mockPrep.seed({ title, has_resume: true, redact_status: 'ok' });
  const id = seeded.id!;
  sessionStorage.setItem('laoji.prep.card', id);
  await request<PrepCard>('post', '/job-cards/{jobCardId}/breakdown', {
    params: { jobCardId: id },
  });
  for (let i = 0; i < 12; i++) {
    const card = await request<PrepCard>('get', '/job-cards/{jobCardId}', {
      params: { jobCardId: id },
    });
    if (!isJobCardInFlight(card)) break;
  }
  const res = await rawFetch('get', '/job-cards/{jobCardId}', { params: { jobCardId: id } });
  const raw = await res.text();
  return { card: JSON.parse(raw) as PrepCard, raw };
}

/** 关闭段不出现标题、正文或「即将开放」占位；已有标题不能是空壳。 */
async function expectStage(
  view: 'analysis' | 'match',
  closedLabels: string[],
  closedCopy: string[],
) {
  renderApp(<PrepApp view={view} pollMs={20} />);
  const stage = await screen.findByTestId('card-stage');
  if (view === 'analysis') {
    expect(await screen.findByRole('heading', { name: '岗位拆解' })).toBeTruthy();
    expect(stage.textContent).toContain('这个岗位要做离线数仓');
  } else {
    expect(await screen.findByTestId('match-panel')).toBeTruthy();
    expect(screen.getByTestId('match-score').textContent).toContain('86/100');
    expect(stage.textContent).toContain('备战清单');
  }
  const text = stage.textContent ?? '';
  for (const label of closedLabels) {
    expect(text).not.toContain(label);
    expect(screen.queryByRole('heading', { name: label })).toBeNull();
  }
  for (const copy of closedCopy) expect(text).not.toContain(copy);
  expect(text).not.toContain('即将开放');
  const headings = [...stage.querySelectorAll('h1,h2,h3,h4')].map((node) =>
    (node.textContent ?? '').trim(),
  );
  expect(headings.length).toBeGreaterThan(0);
  expect(headings.every((heading) => heading.length > 0)).toBe(true);
  cleanup();
}

beforeEach(() => {
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe('AC-09-42 岗位真相局与面试策略按开关裁剪', () => {
  it.each(COMBOS)(
    'AC-09-42 feature_p1_1b_enabled=$p1b feature_p1_1d_enabled=$p1d 关闭段不返回，开启段正常，页面无关闭段标题',
    async ({ p1b, p1d }) => {
      mockPrep.setFeatures({ p1b, p1d });
      const { card, raw } = await analyze(`1b${p1b ? '开' : '关'}1d${p1d ? '开' : '关'}`);

      expect(card.analyze_status).toBe('ready');
      expect(card.step_status).toEqual({ breakdown: 'ok', match: 'ok', plan: 'ok' });
      expect(card.breakdown?.summary).toContain('离线数仓');
      expect(card.breakdown?.skills?.map((skill) => skill.name)).toEqual(['Hive', 'Spark', '沟通']);
      expect(card.breakdown?.career_paths).toHaveLength(3);
      expect(card.match).toMatchObject({
        score: 86,
        confidence: 'normal',
        basis: 'resume',
        strengths: ['Hive 与离线开发'],
      });
      expect(card.plan?.checklist?.map((item) => item.text)).toEqual([
        '补一条 Hive 分区笔记',
        '整理 Spark 调优要点',
      ]);

      expect(raw.includes('"truth"')).toBe(p1b);
      expect(raw.includes('"strategy"')).toBe(p1d);
      if (p1b) expect(card.breakdown?.truth).toEqual(TRUTH);
      else expect(card.breakdown?.truth).toBeUndefined();
      if (p1d) expect(card.plan?.strategy).toEqual(STRATEGY);
      else expect(card.plan?.strategy).toBeUndefined();

      await expectStage('analysis', p1b ? [] : ['岗位真相局'], p1b ? [] : TRUTH_COPY);
      await expectStage('match', p1d ? [] : ['面试策略'], p1d ? [] : STRATEGY_COPY);
    },
  );
});
