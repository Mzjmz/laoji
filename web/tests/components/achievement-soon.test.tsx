// @vitest-environment jsdom
/**
 * AC-G-2（PRD v2.7 §2.4）：5 处成就卡。
 * P04 / P05 / P06 / P08 是知识园丁，P14 是成就墙。
 * 查看时只有静态 prep.coming_soon（即将开放），没有数字，成就接口调用次数为 0。
 * 组件缺失或出现数字时用 it.fails 锁住，不改产品代码。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { server } from '@/mocks/node';
import { mockKnowledge } from '@/mocks/fe-b-knowledge';
import { t } from '@/lib/i18n';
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

/** 成就卡：区域名、aria 名称，或带位置标题的 section。 */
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
}

function renderShell(children: ReactNode) {
  return renderWithProviders(<KnowledgeShell>{children}</KnowledgeShell>);
}

/**
 * 页面先渲染到稳定节点，再查成就卡与成就接口。
 * 卡缺失或带数字时断言失败，由 it.fails 锁成预期失败。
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
}

beforeEach(() => {
  setViewport(1440);
  mockKnowledge.reset();
  achievementCalls.length = 0;
  server.events.on('request:start', ({ request }) => {
    if (isAchievementUrl(request.url)) achievementCalls.push(`${request.method} ${request.url}`);
  });
});

afterEach(() => {
  cleanup();
  server.events.removeAllListeners();
});

describe('AC-G-2 成就卡只有静态即将开放', () => {
  it.fails('AC-G-2 P04 知识库知识园丁只有静态「即将开放」，没有数字，不调用成就接口', async () => {
    // DEFECT: P04 没有知识园丁。PRD v2.7 §2.4 / AC-G-2 要求左下成就卡只有静态「即将开放」，没有数字，不调用成就接口。
    renderShell(<EntryList />);
    await expectSoonCard('P04', '知识园丁', async () => {
      await screen.findByTestId('entry-card');
      expect(document.querySelector('[data-page="P04"]')).toBeTruthy();
    });
  });

  it.fails('AC-G-2 P05 条目页知识园丁只有静态「即将开放」，没有数字，不调用成就接口', async () => {
    // DEFECT: P05 没有知识园丁。PRD v2.7 §2.4 / AC-G-2 要求该处只有静态「即将开放」，没有数字，不调用成就接口。
    const entryId = mockKnowledge.state.entries[0]!.id!;
    renderShell(<EntryDetail entryId={entryId} />);
    await expectSoonCard('P05', '知识园丁', async () => {
      await screen.findByTestId('detail-content');
      expect(document.querySelector('[data-page="P05-detail"]')).toBeTruthy();
    });
  });

  it.fails(
    'AC-G-2 P06 录入抽屉知识园丁只有静态「即将开放」，没有数字，不调用成就接口',
    async () => {
      // DEFECT: P06 没有知识园丁。PRD v2.7 §2.4 / AC-G-2 要求该处只有静态「即将开放」，没有数字，不调用成就接口。
      renderShell(<EntryList />);
      fireEvent.click(await screen.findByTestId('open-drawer'));
      await expectSoonCard('P06', '知识园丁', async () => {
        await screen.findByRole('dialog', { name: '录入' });
        expect(document.querySelector('[data-page="P06-drawer"]')).toBeTruthy();
      });
    },
  );

  it.fails('AC-G-2 P08 问老己知识园丁只有静态「即将开放」，没有数字，不调用成就接口', async () => {
    // DEFECT: P08 没有知识园丁。PRD v2.7 §2.4 / AC-G-2 要求该处只有静态「即将开放」，没有数字，不调用成就接口。
    renderShell(<EntryList />);
    await expectSoonCard('P08', '知识园丁', async () => {
      await screen.findByRole('heading', { name: '问老己' });
      expect(document.querySelector('[data-page="P08"]')).toBeTruthy();
    });
  });

  it.fails('AC-G-2 P14 设置成就墙只有静态「即将开放」，没有数字，不调用成就接口', async () => {
    // DEFECT: P14 没有成就墙。PRD v2.7 §2.4 / AC-G-2 要求成就墙只有静态「即将开放」，没有数字，不调用成就接口。
    renderWithProviders(<SettingsPage />);
    await expectSoonCard('P14', '成就墙', () => screen.findByRole('heading', { name: '账号' }));
  });
});
