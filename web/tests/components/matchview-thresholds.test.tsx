// @vitest-environment jsdom
/**
 * AC-09-22（PRD v2.7 §4.6、prep-states J7 / J12）匹配卡四条边界，每条一个用例。
 * MatchView 不重算分数：openapi 约定 confidence=low → prep.match_low_conf，
 * J7 还要求 basis=resume、分数 ≥80、且至少 3 个技能带证据。
 * 卡片按 §4.6 带上 confidence：有效证据技能数 < 3 为 low，否则为 normal。
 * 本文件不覆盖「权重覆盖 < 50%」那条（同样写成 confidence=low，不是另一套界面）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { cleanup, screen } from '@testing-library/react';
import { MatchView } from '@/components/prep/MatchView';
import { t } from '@/lib/i18n';
import type { PrepCard } from '@/lib/prep/types';
import { newJobCard } from '@/mocks/fixtures';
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

const RESUME_ID = '00000000-0000-4000-8000-0000000000aa';
const NAMES = ['Hive', 'Spark', '指标口径'] as const;

type MatchSkill = NonNullable<NonNullable<PrepCard['match']>['skills']>[number];

/** 一条已通过服务端校验的简历证据（quote 规范化后不少于 6 字）。界面只数 evidence 是否非空。 */
function evidenced(name: string): MatchSkill {
  return {
    name,
    level: 'mastered',
    evidence: [{ type: 'resume', ref_id: RESUME_ID, quote: `熟悉${name}并有落地经验` }],
  };
}

/**
 * basis=resume。evidencedCount 是带有效证据的技能数。
 * 数到 2 时再挂一条无证据的缺口技能，避免把「数组长度」当成「有效证据技能数」。
 */
function card(score: number, evidencedCount: number): PrepCard {
  const skills: MatchSkill[] = NAMES.slice(0, evidencedCount).map((name) => evidenced(name));
  if (evidencedCount === 2) skills.push({ name: '沟通', level: 'gap', evidence: [] });
  const confidence = evidencedCount < 3 ? 'low' : 'normal';
  return newJobCard({
    has_resume: true,
    analyze_status: 'ready',
    resume_file_id: RESUME_ID,
    match_basis: 'resume',
    match_score: score,
    confidence,
    match: {
      score,
      basis: 'resume',
      confidence,
      strengths: ['离线开发'],
      improvements: [],
      skills,
    },
  });
}

function renderMatch(target: PrepCard) {
  return renderWithProviders(
    <MatchView card={target} onUpload={() => undefined} onToggle={async () => undefined} />,
  );
}

function panel() {
  return screen.getByTestId('match-panel');
}

afterEach(() => {
  cleanup();
});

describe('AC-09-22 匹配卡阈值', () => {
  it('AC-09-22 score=80 且有效证据充足：data-pose=happy 与 prep.match_high', () => {
    renderMatch(card(80, 3));
    const score = screen.getByTestId('match-score');
    expect(score.textContent).toContain('80/100');
    expect(score.getAttribute('data-low')).toBe('false');
    expect(panel().querySelector('[data-pose="happy"]')).toBeTruthy();
    const high = screen.getByText(t('prep.match_high'));
    expect(high.getAttribute('data-copy-key')).toBe('prep.match_high');
    expect(panel().querySelector('[data-cell="J7"]')).toBeTruthy();
    expect(screen.queryByText(t('prep.match_low_conf'))).toBeNull();
  });

  it('AC-09-22 score=79：不出 J7', () => {
    renderMatch(card(79, 3));
    expect(screen.getByTestId('match-score').textContent).toContain('79/100');
    expect(panel().querySelector('[data-cell="J7"]')).toBeNull();
    expect(panel().querySelector('[data-pose]')).toBeNull();
    expect(screen.queryByText(t('prep.match_high'))).toBeNull();
  });

  it('AC-09-22 有效证据技能=2：prep.match_low_conf、分数浅色，不出 J7', () => {
    renderMatch(card(80, 2));
    const score = screen.getByTestId('match-score');
    expect(score.textContent).toContain('80/100');
    expect(score.getAttribute('data-low')).toBe('true');
    expect(score.className).toContain('text-fg-3');
    const low = screen.getByText(t('prep.match_low_conf'));
    expect(low.getAttribute('data-copy-key')).toBe('prep.match_low_conf');
    expect(panel().querySelector('[data-cell="J7"]')).toBeNull();
    expect(panel().querySelector('[data-pose]')).toBeNull();
    expect(screen.queryByText(t('prep.match_high'))).toBeNull();
  });

  it('AC-09-22 有效证据技能=3：不出 prep.match_low_conf', () => {
    renderMatch(card(80, 3));
    const score = screen.getByTestId('match-score');
    expect(score.textContent).toContain('80/100');
    expect(score.getAttribute('data-low')).toBe('false');
    expect(score.className).toContain('text-ink');
    expect(score.className).not.toContain('text-fg-3');
    expect(screen.queryByText(t('prep.match_low_conf'))).toBeNull();
    expect(panel().querySelector('[data-copy-key="prep.match_low_conf"]')).toBeNull();
  });
});
