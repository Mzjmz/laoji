// @vitest-environment jsdom
/** A11Y-05：非对话页修过的控件 class 含 min-h-11 / min-w-11。图标视觉尺寸不改。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
import { server } from '@/mocks/node';
import { mockPrep } from '@/mocks/fe-a-prep';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import type { Space } from '@/lib/knowledge/api';
import { renderWithProviders } from './render-with-providers';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/knowledge',
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    prefetch: () => undefined,
    refresh: () => undefined,
  }),
}));

import { EntryList } from '@/app/knowledge/_components/EntryList';
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import { DeleteSpace } from '@/app/knowledge/_components/SpaceActions';
import { CardColumn } from '@/components/prep/CardColumn';
import { QuestionsView } from '@/components/prep/QuestionsView';
import { SettingsNav } from '@/components/settings/SettingsNav';
import { AppShell } from '@/components/shell/AppShell';

const QUESTION_ID = '00000000-0000-4000-8000-0000000000a1';

const space: Space = {
  id: '00000000-0000-4000-8000-0000000000aa',
  name: '练习',
  type: 'custom',
  role_key: null,
  description: null,
  icon: null,
  is_system: false,
  entry_count: 0,
  updated_at: '2026-11-01T00:00:00.000Z',
};

function expectTouch(el: Element) {
  expect(el.className).toContain('min-h-11');
  expect(el.className).toContain('min-w-11');
}

beforeEach(() => {
  server.use(...knowledgeHandlers);
  mockKnowledge.reset();
  mockPrep.reset();
});

afterEach(() => cleanup());

describe('A11Y-05 触控区', () => {
  it('顶栏用户菜单至少 44px', () => {
    renderWithProviders(
      <AppShell showAccount={false}>
        <p>主区</p>
      </AppShell>,
    );
    expectTouch(screen.getByTestId('user-menu'));
  });

  it('押题展开钮至少 44px，字号仍是 text-xs', () => {
    const card = mockPrep.seed({
      questions_status: 'ready',
      questions: [
        {
          id: QUESTION_ID,
          category: 'technical',
          stem: '题干',
          skill: '考察',
          basis: 'jd',
          points: ['要点'],
          status: 'unpracticed',
        },
      ],
    });
    renderWithProviders(<QuestionsView card={card} />);
    const expand = screen.getByTestId(`expand-${QUESTION_ID}`);
    expectTouch(expand);
    expect(expand.className).toContain('text-xs');
  });

  it('岗位卡更多操作至少 44px，圆点视觉仍是 h-6', async () => {
    const card = mockPrep.seed({ title: '数据开发' });
    renderWithProviders(
      <CardColumn
        items={[card]}
        selected={card.id ?? null}
        liveProgress={null}
        onSelect={() => undefined}
        onDeleted={() => undefined}
      />,
    );
    const menu = await screen.findByRole('button', { name: '更多操作' });
    expectTouch(menu);
    expect(menu.querySelector('span')?.className).toContain('h-6');
  });

  it('知识库条目标题、删除空间、设置导航至少 44px', async () => {
    renderWithProviders(
      <KnowledgeShell>
        <EntryList />
      </KnowledgeShell>,
    );
    const title = (await screen.findByTestId('entry-card')).querySelector('a');
    expect(title).toBeTruthy();
    expectTouch(title!);

    cleanup();
    renderWithProviders(<DeleteSpace space={space} />);
    expectTouch(screen.getByTestId('delete-space'));

    cleanup();
    renderWithProviders(<SettingsNav />);
    const links = within(screen.getByRole('navigation', { name: '设置' })).getAllByRole('link');
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) expectTouch(link);
  });
});
