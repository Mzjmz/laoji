// @vitest-environment jsdom
/**
 * AC-08-8 / PRD §4 规则 7：问答和报告页固定显示「AI 生成，仅供参考」。
 * 岗位解析结果、简历匹配结果各显示一次，正文与附录 F ai.disclaimer 一致。
 * 失败态和空态不显示。免责声明不进 StateCells 的 design 格（无 data-cell）。
 */
import { cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { AnalysisView } from '@/components/prep/AnalysisView';
import { MatchView } from '@/components/prep/MatchView';
import { COPY } from '@/lib/generated/error-map';
import { t } from '@/lib/i18n';
import { server } from '@/mocks/node';
import { MOCK_BASE } from '@/mocks/utils';
import type { PrepCard } from '@/lib/prep/types';
import { renderWithProviders } from './render-with-providers';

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

const DISCLAIMER = 'AI 生成，仅供参考';

const BREAKDOWN = {
  summary: '这个虚构岗位要做离线模型和指标口径。',
  skills: [{ name: 'Hive', kind: 'hard' as const, weight: 70 }],
  career_paths: [{ track: 'tech_expert' as const, desc: '深耕计算引擎' }],
};

function analysis(over: Partial<PrepCard> = {}): PrepCard {
  return {
    id: '00000000-0000-4000-8000-0000000000d4',
    title: '虚构数仓岗',
    phase: 'done',
    analyze_status: 'ready',
    progress: 100,
    breakdown: BREAKDOWN,
    j14_free_pending: false,
    ...over,
  };
}

function match(over: Partial<PrepCard> = {}): PrepCard {
  return {
    id: '00000000-0000-4000-8000-0000000000d5',
    title: '虚构数仓岗',
    phase: 'done',
    analyze_status: 'ready',
    has_resume: true,
    j14_free_pending: false,
    match_basis: 'resume',
    match_score: 86,
    confidence: 'normal',
    match: {
      score: 86,
      basis: 'resume',
      confidence: 'normal',
      strengths: ['离线开发'],
      improvements: ['指标口径'],
      skills: [
        {
          name: 'Hive',
          level: 'mastered',
          evidence: [
            {
              type: 'resume',
              ref_id: '00000000-0000-4000-8000-0000000000aa',
              quote: '做过虚构离线任务',
            },
          ],
        },
      ],
    },
    ...over,
  };
}

function disclaimerIn(root: ParentNode) {
  return [...root.querySelectorAll('[data-copy-key="ai.disclaimer"]')];
}

function expectOnceAtBottom(root: HTMLElement) {
  const nodes = disclaimerIn(root);
  expect(nodes).toHaveLength(1);
  const node = nodes[0];
  expect(node?.textContent).toBe(DISCLAIMER);
  expect(node?.textContent).toBe(t('ai.disclaimer'));
  expect(COPY['ai.disclaimer']).toBe(DISCLAIMER);
  expect(root.lastElementChild).toBe(node);
  expect(node?.getAttribute('data-cell')).toBeNull();
  expect(disclaimerIn(document)).toHaveLength(1);
}

function expectHidden() {
  expect(disclaimerIn(document)).toHaveLength(0);
  expect(document.body.textContent ?? '').not.toContain(DISCLAIMER);
}

beforeEach(() => {
  server.use(
    http.get(`${MOCK_BASE}/config/public`, () =>
      HttpResponse.json({
        wechat_login_enabled: false,
        resume_upload_enabled: true,
        terms_version: 'v1',
        feature_questions_enabled: false,
        job_cards_max: 50,
        resume_files_max: 20,
      }),
    ),
  );
});

afterEach(() => {
  cleanup();
});

describe('AC-08-8 岗位解析与匹配报告的免责声明', () => {
  it('AC-08-8 岗位解析结果底部只显示一次附录 F「AI 生成，仅供参考」', () => {
    const ready = renderWithProviders(<AnalysisView card={analysis()} />);
    const article = ready.getByTestId('breakdown');
    expectOnceAtBottom(article);
    ready.unmount();

    const partial = renderWithProviders(
      <AnalysisView card={analysis({ analyze_status: 'partial', phase: 'awaiting_retry' })} />,
    );
    expectOnceAtBottom(partial.getByTestId('breakdown'));
  });

  it('AC-08-8 简历匹配结果底部只显示一次附录 F「AI 生成，仅供参考」', () => {
    const resume = renderWithProviders(
      <MatchView card={match()} onUpload={() => undefined} onToggle={async () => undefined} />,
    );
    expectOnceAtBottom(resume.getByTestId('match-panel'));
    resume.unmount();

    const fromKb = renderWithProviders(
      <MatchView
        card={match({
          has_resume: false,
          match_basis: 'kb',
          match_score: 64,
          confidence: 'low',
          match: {
            score: 64,
            basis: 'kb',
            confidence: 'low',
            strengths: ['知识库里的虚构笔记'],
            improvements: [],
            skills: [],
          },
        })}
        onUpload={() => undefined}
        onToggle={async () => undefined}
      />,
    );
    expectOnceAtBottom(fromKb.getByTestId('match-panel'));
  });

  it('AC-08-8 解析失败、匹配失败和空态不显示免责声明', () => {
    const hidden: PrepCard[] = [
      analysis({ analyze_status: 'failed', phase: 'failed', breakdown: null }),
      analysis({ analyze_status: 'failed', phase: 'failed', breakdown: BREAKDOWN }),
      analysis({ analyze_status: 'ready', breakdown: null }),
      analysis({ analyze_status: 'generating', phase: 'running', progress: 0, breakdown: null }),
    ];
    for (const card of hidden) {
      const view = render(<AnalysisView card={card} />);
      expect(view.queryByTestId('breakdown') === null || card.analyze_status === 'failed').toBe(
        true,
      );
      expectHidden();
      view.unmount();
    }

    const matchHidden: PrepCard[] = [
      match({
        analyze_status: 'failed',
        phase: 'failed',
        match_score: 80,
        match: {
          score: 80,
          basis: 'resume',
          confidence: 'normal',
          strengths: ['离线开发'],
          improvements: [],
          skills: [],
        },
      }),
      match({
        analyze_status: 'ready',
        match_basis: 'none',
        has_resume: false,
        match_score: 41,
        confidence: 'low',
        match: {
          score: 41,
          basis: 'none',
          confidence: 'low',
          strengths: [],
          improvements: [],
          skills: [],
        },
      }),
      {
        analyze_status: 'ready',
        phase: 'done',
        title: '虚构数仓岗',
        j14_free_pending: false,
      },
      match({
        match: undefined,
        match_score: null,
        match_basis: 'resume',
        plan: { checklist: [{ id: 'c1', text: '补一条虚构笔记', done: false }] },
      }),
    ];
    for (const card of matchHidden) {
      const view = renderWithProviders(
        <MatchView card={card} onUpload={() => undefined} onToggle={async () => undefined} />,
      );
      expectHidden();
      view.unmount();
    }
  });
});
