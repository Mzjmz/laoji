// @vitest-environment jsdom
/**
 * AC-09-5a / AC-09-6：MatchView 依据三态，表驱动。
 * prep-ui 已分别走自述、知识库命中、引导态整页。这里不重复那些单场景，
 * 只钉匹配卡：不出分 + prep.match_guide；出分且只带 prep.match_no_resume；
 * 有简历时两者都不出现。basis≠resume 时 confidence 为 low，仍不得出现 prep.match_low_conf（PRD §4.6）。
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MatchView } from '@/components/prep/MatchView';
import { makeQueryClient, qk } from '@/lib/api/hooks';
import { t } from '@/lib/i18n';
import type { PrepCard } from '@/lib/prep/types';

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

const COPY_KEYS = ['prep.match_guide', 'prep.match_no_resume', 'prep.match_low_conf'] as const;
type BasisCopy = (typeof COPY_KEYS)[number];
type Basis = 'none' | 'self' | 'kb' | 'resume';

type Row = {
  basis: Basis;
  /** 卡上的分数。引导态即使带数字也不出分。 */
  score: number;
  confidence: 'low' | 'normal';
  selfIntro: string | null;
};

type Scenario = {
  ac: string;
  title: string;
  /** 同一展示契约。自述与知识库命中同属第二态。 */
  rows: Row[];
  showScore: boolean;
  /** 唯一允许的依据文案。有简历时为 null，引导和未上传简历都不出现。 */
  only: BasisCopy | null;
};

const scenarios: Scenario[] = [
  {
    ac: 'AC-09-6',
    title: '无简历、无自述、无知识库命中不出分，只显示匹配引导',
    rows: [{ basis: 'none', score: 41, confidence: 'low', selfIntro: null }],
    showScore: false,
    only: 'prep.match_guide',
  },
  {
    ac: 'AC-09-5a',
    title: '无简历但有自述或知识库命中时出分，只显示未上传简历',
    rows: [
      { basis: 'self', score: 58, confidence: 'low', selfIntro: '做过离线数仓和指标口径' },
      { basis: 'kb', score: 64, confidence: 'low', selfIntro: null },
    ],
    showScore: true,
    only: 'prep.match_no_resume',
  },
  {
    ac: 'AC-09-5a AC-09-6',
    title: '有简历时不显示匹配引导，也不显示未上传简历',
    rows: [{ basis: 'resume', score: 70, confidence: 'normal', selfIntro: null }],
    showScore: true,
    only: null,
  },
];

function cardOf(row: Row): PrepCard {
  return {
    phase: 'done',
    analyze_status: 'ready',
    has_resume: row.basis === 'resume',
    resume_file_id: row.basis === 'resume' ? '00000000-0000-4000-8000-0000000000a1' : null,
    self_intro: row.selfIntro,
    match_basis: row.basis,
    match_score: row.score,
    confidence: row.confidence,
    j14_free_pending: false,
    match: {
      score: row.score,
      confidence: row.confidence,
      basis: row.basis,
      strengths: [],
      improvements: [],
      skills: [],
    },
  };
}

function renderMatch(row: Row) {
  const qc = makeQueryClient();
  qc.setQueryData(qk.config, {
    wechat_login_enabled: false,
    resume_upload_enabled: true,
    terms_version: 'v1',
    feature_questions_enabled: true,
    job_cards_max: 50,
    resume_files_max: 20,
  });
  return render(
    <QueryClientProvider client={qc}>
      <MatchView card={cardOf(row)} onUpload={() => {}} onToggle={async () => {}} />
    </QueryClientProvider>,
  );
}

function copyNode(key: BasisCopy) {
  return document.querySelector(`[data-copy-key="${key}"]`);
}

/** 只出现指定的那一枚依据文案，正文与附录 F 一致。 */
function expectOnly(only: BasisCopy | null) {
  const visible = COPY_KEYS.filter((key) => copyNode(key));
  expect(visible).toEqual(only ? [only] : []);
  if (only) expect(copyNode(only)?.textContent).toBe(t(only));
}

afterEach(() => {
  cleanup();
});

describe('MatchView 依据三态', () => {
  it.each(scenarios)('$ac $title', (scenario) => {
    for (const row of scenario.rows) {
      renderMatch(row);
      expect(screen.getByTestId('match-panel')).toBeTruthy();
      expectOnly(scenario.only);
      const score = screen.queryByTestId('match-score');
      if (scenario.showScore) {
        expect(score?.textContent).toBe(`${row.score}/100`);
        expect(score?.getAttribute('data-low')).toBe('false');
      } else {
        expect(score).toBeNull();
        expect(document.body.textContent).not.toContain(`${row.score}/100`);
      }
      cleanup();
    }
  });

  it('AC-09-5a AC-09-6 引导、未上传简历、低置信度互斥，有简历时前两者都不出现', () => {
    const outcomes = new Set<BasisCopy | null>();
    for (const scenario of scenarios) {
      outcomes.add(scenario.only);
      for (const row of scenario.rows) {
        renderMatch(row);
        const visible = COPY_KEYS.filter((key) => copyNode(key));
        expect(visible.length).toBeLessThanOrEqual(1);
        expect(
          visible.includes('prep.match_guide') && visible.includes('prep.match_no_resume'),
        ).toBe(false);
        expect(
          visible.includes('prep.match_no_resume') && visible.includes('prep.match_low_conf'),
        ).toBe(false);
        expect(
          visible.includes('prep.match_guide') && visible.includes('prep.match_low_conf'),
        ).toBe(false);
        if (visible.includes('prep.match_guide')) {
          expect(screen.queryByTestId('match-score')).toBeNull();
          expect(screen.getByRole('link', { name: '去记录' }).getAttribute('href')).toBe(
            '/knowledge/new',
          );
        }
        if (row.basis !== 'resume') {
          expect(copyNode('prep.match_low_conf')).toBeNull();
        }
        if (row.basis === 'resume') {
          expect(copyNode('prep.match_guide')).toBeNull();
          expect(copyNode('prep.match_no_resume')).toBeNull();
          expect(screen.getByTestId('match-score')).toBeTruthy();
        }
        cleanup();
      }
    }
    expect(outcomes.size).toBe(3);
    expect(outcomes.has('prep.match_guide')).toBe(true);
    expect(outcomes.has('prep.match_no_resume')).toBe(true);
    expect(outcomes.has(null)).toBe(true);
  });
});
