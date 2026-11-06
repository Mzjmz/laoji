// @vitest-environment jsdom
/**
 * AC-G-2（PRD v2.7 §2.4）：5 处成就卡。
 * P04 / P05 / P06 / P08 是知识园丁，P14 是成就墙。
 * 查看时只有静态 prep.coming_soon（即将开放），没有数字，成就接口调用次数为 0。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { server } from '@/mocks/node';
import { mockKnowledge } from '@/mocks/fe-b-knowledge';
import { t } from '@/lib/i18n';
import { _queue, _resetTrack } from '@/lib/track';
import { AchievementSoon } from '@/components/achievement/AchievementSoon';
import { setViewport } from '../narrow';
import { renderWithProviders } from './render-with-providers';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/knowledge',
  useParams: () => ({ id: '' }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: () => undefined }),
}));

import { EntryList } from '@/app/knowledge/_components/EntryList';
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import { EntryDetail } from '@/app/knowledge/entries/_components/EntryDetail';
import SettingsPage from '@/app/settings/page';

const SOON = t('prep.coming_soon');
const achievementCalls: string[] = [];

function isAchievementUrl(url: string): boolean {
  return /achievement/i.test(url);
}

/** 成就卡：区域名、aria 名称，或带位置标题的 data-achievement。 */
function achievementCard(label: '知识园丁' | '成就墙'): HTMLElement | null {
  const region = screen.queryByRole('region', { name: label });
  if (region) return region;
  const labelled = screen.queryByLabelText(label);
  if (labelled instanceof HTMLElement) return labelled;
  const node = screen.queryByText(label, { exact: false });
  if (!node) return null;
  const host = node.closest('section, aside, article, [data-achievement]');
  return host instanceof HTMLElement ? host : node instanceof HTMLElement ? node : null;
}

function assertStaticSoon(card: HTMLElement, where: string) {
  const text = (card.textContent ?? '').replace(/\s+/g, ' ').trim();
  expect(text, `${where} 应显示静态「${SOON}」`).toContain(SOON);
  expect(text, `DEFECT: ${where} 成就卡出现数字`).not.toMatch(/\d/);
  expect(text, `DEFECT: ${where} 成就卡出现 Lv`).not.toMatch(/Lv/i);
  expect(
    card.querySelector('[role="progressbar"], progress, meter, [aria-valuenow]'),
    `DEFECT: ${where} 成就卡出现进度`,
  ).toBeNull();
  expect(card.querySelector('a, [role="link"]'), `${where} 成就卡里出现链接`).toBeNull();
}

/** 点一次占位卡：队列里只有这一条，props 只有 position。 */
function expectPlaceholderClick(label: '知识园丁' | '成就墙', where: string) {
  const hits = _queue().filter((event) => event.name === 'achievement_placeholder_click');
  expect(hits, `${where} 点击应上报一次`).toHaveLength(1);
  expect(hits[0]?.props, `${where} props 只能有 position`).toEqual({ position: label });
}

function renderShell(children: ReactNode) {
  return renderWithProviders(<KnowledgeShell>{children}</KnowledgeShell>);
}

/**
 * 页面先渲染到稳定节点，再查成就卡与成就接口。
 * 卡缺失、带数字或调用成就接口时断言失败。
 */
async function expectSoonCard(
  where: string,
  label: '知识园丁' | '成就墙',
  ready: () => Promise<unknown>,
) {
  await ready();
  expect(achievementCalls, `DEFECT: ${where} 调用了成就接口`).toEqual([]);
  const card = achievementCard(label);
  expect(card, `DEFECT: ${where} 缺少成就卡「${label}」`).not.toBeNull();
  assertStaticSoon(card!, where);
  _resetTrack();
  fireEvent.click(card!);
  expectPlaceholderClick(label, where);
  expect(achievementCalls, `DEFECT: ${where} 点击后调用了成就接口`).toEqual([]);
  assertStaticSoon(card!, where);
}

beforeEach(() => {
  setViewport(1440);
  mockKnowledge.reset();
  achievementCalls.length = 0;
  _resetTrack();
  server.events.on('request:start', ({ request }) => {
    if (isAchievementUrl(request.url)) achievementCalls.push(`${request.method} ${request.url}`);
  });
});

afterEach(() => {
  cleanup();
  _resetTrack();
  server.events.removeAllListeners();
});

describe('AC-G-2 成就卡只有静态即将开放', () => {
  it('AC-G-2 P04 知识库知识园丁只有静态「即将开放」，没有数字，不调用成就接口', async () => {
    renderShell(<EntryList />);
    await expectSoonCard('P04', '知识园丁', async () => {
      await screen.findByTestId('entry-card');
      expect(document.querySelector('[data-page="P04"]')).toBeTruthy();
    });
  });

  it('AC-G-2 P05 条目页知识园丁只有静态「即将开放」，没有数字，不调用成就接口', async () => {
    const entryId = mockKnowledge.state.entries[0]!.id!;
    renderShell(<EntryDetail entryId={entryId} />);
    await expectSoonCard('P05', '知识园丁', async () => {
      await screen.findByTestId('detail-content');
      expect(document.querySelector('[data-page="P05-detail"]')).toBeTruthy();
    });
  });

  it('AC-G-2 P06 录入抽屉知识园丁只有静态「即将开放」，没有数字，不调用成就接口', async () => {
    renderShell(<EntryList />);
    fireEvent.click(await screen.findByTestId('open-drawer'));
    await expectSoonCard('P06', '知识园丁', async () => {
      await screen.findByRole('dialog', { name: '录入' });
      expect(document.querySelector('[data-page="P06-drawer"]')).toBeTruthy();
    });
  });

  it('AC-G-2 P08 问老己知识园丁只有静态「即将开放」，没有数字，不调用成就接口', async () => {
    renderShell(<EntryList />);
    await expectSoonCard('P08', '知识园丁', async () => {
      await screen.findByRole('heading', { name: '问老己' });
      expect(document.querySelector('[data-page="P08"]')).toBeTruthy();
    });
  });

  it('AC-G-2 P14 设置成就墙只有静态「即将开放」，没有数字，不调用成就接口', async () => {
    renderWithProviders(<SettingsPage />);
    await expectSoonCard('P14', '成就墙', () => screen.findByRole('heading', { name: '账号' }));
  });
});

describe('附录 D achievement_placeholder_click', () => {
  it('点击知识园丁上报一次，props 只有 position', () => {
    renderWithProviders(<AchievementSoon label="知识园丁" />);
    fireEvent.click(screen.getByRole('button', { name: '知识园丁' }));
    expectPlaceholderClick('知识园丁', '知识园丁');
    assertStaticSoon(screen.getByRole('button', { name: '知识园丁' }), '知识园丁');
  });

  it('点击成就墙上报一次，props 只有 position', () => {
    renderWithProviders(<AchievementSoon label="成就墙" />);
    fireEvent.click(screen.getByRole('button', { name: '成就墙' }));
    expectPlaceholderClick('成就墙', '成就墙');
    assertStaticSoon(screen.getByRole('button', { name: '成就墙' }), '成就墙');
  });
});
