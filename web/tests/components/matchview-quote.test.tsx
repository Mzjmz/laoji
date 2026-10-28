// @vitest-environment jsdom
/**
 * AC-09-3 / AC-09-18：prep-02-match 每条证据显示来源标签和 quote。
 * 不截断（PRD 上限 120 字，产品否决 60 字截断），不跳转，纯文本。
 */
import { cleanup, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MatchView } from '@/components/prep/MatchView';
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
const ENTRY_ID = '00000000-0000-4000-8000-0000000000e1';

type MatchSkill = NonNullable<NonNullable<PrepCard['match']>['skills']>[number];

function card(skills: MatchSkill[], plan?: PrepCard['plan']): PrepCard {
  return newJobCard({
    has_resume: true,
    analyze_status: 'ready',
    resume_file_id: RESUME_ID,
    match_basis: 'resume',
    match_score: 72,
    confidence: 'normal',
    plan,
    match: {
      score: 72,
      basis: 'resume',
      confidence: 'normal',
      strengths: [],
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

function chips() {
  return screen.getAllByTestId('evidence');
}

afterEach(() => {
  cleanup();
});

describe('MatchView 证据 quote', () => {
  it('AC-09-3 AC-09-18 有 quote 时显示来源标签和全文，120 字不截断', () => {
    const full = '仓'.repeat(120);
    renderMatch(
      card([
        {
          name: 'Hive',
          level: 'mastered',
          evidence: [
            { type: 'resume', ref_id: RESUME_ID, quote: full },
            { type: 'entry', ref_id: ENTRY_ID, quote: '数仓分层笔记' },
            { type: 'self', ref_id: RESUME_ID, quote: '跨团队沟通推进需求' },
          ],
        },
      ]),
    );
    const nodes = chips();
    expect(nodes.map((node) => node.textContent)).toEqual([
      `简历 ${full}`,
      '条目 数仓分层笔记',
      '自述 跨团队沟通推进需求',
    ]);
    expect(nodes[0]?.className).toContain('rounded-pill');
    expect(nodes[0]?.className).toContain('bg-muted');
    expect([...(nodes[0]?.textContent ?? '')].length).toBe([...`简历 ${full}`].length);
    expect(nodes[0]?.textContent).toContain('仓'.repeat(61));
  });

  it('AC-09-3 没有 quote 时只显示来源标签', () => {
    renderMatch(
      card([
        {
          name: '沟通',
          level: 'gap',
          evidence: [
            { type: 'self', ref_id: RESUME_ID, quote: '' },
            { type: 'resume', ref_id: RESUME_ID, quote: '   ' },
          ],
        },
      ]),
    );
    expect(chips().map((node) => node.textContent)).toEqual(['自述', '简历']);
  });

  it('AC-09-3 证据不是链接，条目也不跳转', () => {
    renderMatch(
      card(
        [
          {
            name: 'Spark',
            level: 'partial',
            evidence: [{ type: 'entry', ref_id: ENTRY_ID, quote: '用 Spark 做离线计算' }],
          },
        ],
        { checklist: [{ id: 'c1', text: '补 Spark', done: false }] },
      ),
    );
    const chip = screen.getByTestId('evidence');
    expect(chip.tagName).toBe('SPAN');
    expect(chip.getAttribute('href')).toBeNull();
    expect(chip.querySelector('a')).toBeNull();
    expect(chip.closest('a')).toBeNull();
    expect(screen.getByTestId('skills').querySelector('a')).toBeNull();
    expect(chip.textContent).not.toContain(ENTRY_ID);
    expect(screen.getByTestId('to-note-c1').tagName).toBe('A');
  });

  it("AC-09-18 '<script>' 按纯文本显示", () => {
    const quote = '<script>';
    renderMatch(
      card([
        {
          name: 'Hive',
          level: 'mastered',
          evidence: [{ type: 'resume', ref_id: RESUME_ID, quote }],
        },
      ]),
    );
    const chip = screen.getByTestId('evidence');
    expect(chip.textContent).toBe(`简历 ${quote}`);
    expect(chip.querySelector('script')).toBeNull();
    expect(chip.innerHTML).toContain('&lt;script&gt;');
    expect(chip.innerHTML).not.toContain('<script');
  });
});
