// @vitest-environment jsdom
/** A11Y-02：加载中礼貌播报现有 common.loading；详情加载不占 role=status；保存中按钮带 aria-busy。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { delay, http, HttpResponse } from 'msw';
import { COPY } from '@/lib/generated/error-map';
import { server } from '@/mocks/node';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import { renderWithProviders } from './render-with-providers';

const nav = vi.hoisted(() => ({ suspend: false }));

vi.mock('next/navigation', () => ({
  useSearchParams: () => {
    if (nav.suspend) throw new Promise(() => {});
    return new URLSearchParams();
  },
  usePathname: () => '/knowledge',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}));

vi.mock('next/dynamic', () => ({
  default: (_loader: unknown, options?: { loading?: () => unknown }) =>
    function MockDynamic() {
      return options?.loading ? options.loading() : null;
    },
}));

import { ComposerProvider } from '@/app/knowledge/_components/composer';
import { SpaceNav } from '@/app/knowledge/_components/SpaceNav';
import { EntryEditor } from '@/app/knowledge/entries/_components/EntryEditor';
import KnowledgeNewPage from '@/app/knowledge/new/page';
import Loading from '@/app/loading';
import { ResumePrivacyView } from '@/components/help/ResumePrivacyView';
import { EntryBody } from '@/components/knowledge/EntryBody';
import { TemplateStep, type PptTemplateOption } from '@/components/ppt/TemplateStep';
import { DetailPending } from '@/components/ui/DetailStatus';

const LOADING = COPY['common.loading'];
const TEMPLATES: PptTemplateOption[] = [
  { id: 'candy_purple', name: '糖果紫', thumbnail_url: '/tpl/candy.png' },
];

beforeEach(() => {
  nav.suspend = false;
  localStorage.clear();
});
afterEach(() => cleanup());

describe('A11Y-02 加载与保存的读屏状态', () => {
  it('详情加载：容器 aria-busy，文案只 aria-live，不占 role=status', () => {
    render(<DetailPending />);
    const box = screen.getByTestId('detail-pending');
    expect(box.getAttribute('aria-busy')).toBe('true');
    const live = box.querySelector('[data-copy-key="common.loading"]');
    expect(live?.textContent).toBe(LOADING);
    expect(live?.getAttribute('aria-live')).toBe('polite');
    expect(live?.getAttribute('role')).toBeNull();
    expect(within(box).queryByRole('status')).toBeNull();
  });

  it('详解 Markdown 加载文案是 status', () => {
    render(<EntryBody source="正文" />);
    expect(screen.getByRole('status').textContent).toBe(LOADING);
  });

  it('新建笔记 Suspense 回退是 status', async () => {
    nav.suspend = true;
    render(<KnowledgeNewPage />);
    const status = await screen.findByRole('status');
    expect(status.textContent).toBe(LOADING);
    expect(status.getAttribute('data-copy-key')).toBe('common.loading');
  });

  it('帮助页加载中是 status，失败分支仍是按钮', () => {
    render(<ResumePrivacyView status="loading" />);
    expect(screen.getByRole('status').textContent).toBe(LOADING);
    cleanup();
    render(<ResumePrivacyView status="error" />);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('button').textContent).toBe(COPY['common.load_failed']);
  });

  it('空间骨架 aria-busy，并对读屏说 common.loading', async () => {
    server.use(
      http.get('*/api/v1/spaces', async () => {
        await delay('infinite');
        return HttpResponse.json([]);
      }),
    );
    renderWithProviders(
      <ComposerProvider>
        <SpaceNav />
      </ComposerProvider>,
    );
    const box = await screen.findByTestId('spaces-skeleton');
    expect(box.getAttribute('aria-busy')).toBe('true');
    expect(within(box).getByRole('status').textContent).toBe(LOADING);
  });

  it('分类骨架 aria-busy，并对读屏说 common.loading', async () => {
    server.use(...knowledgeHandlers);
    server.use(
      http.get('*/api/v1/spaces/:spaceId/categories', async () => {
        await delay('infinite');
        return HttpResponse.json([]);
      }),
    );
    mockKnowledge.reset();
    renderWithProviders(
      <ComposerProvider>
        <SpaceNav />
      </ComposerProvider>,
    );
    const box = await screen.findByTestId('categories-skeleton');
    expect(box.getAttribute('aria-busy')).toBe('true');
    expect(within(box).getByRole('status').textContent).toBe(LOADING);
    expect(screen.queryByTestId('spaces-skeleton')).toBeNull();
  });

  it('模板加载只把文案标成 status，容器保持 aria-busy 且不重复播报', () => {
    render(<TemplateStep templates={TEMPLATES} loadState="loading" onSelect={() => {}} />);
    const box = screen.getByTestId('ppt-template-loading');
    expect(box.getAttribute('aria-busy')).toBe('true');
    expect(box.getAttribute('role')).toBeNull();
    expect(within(box).getByRole('status').textContent).toBe(LOADING);
    expect(within(box).getAllByRole('status')).toHaveLength(1);
  });

  it('保存进行中按钮 aria-busy，字面仍是保存中…', async () => {
    server.use(
      ...knowledgeHandlers,
      http.get('*/api/v1/me', () =>
        HttpResponse.json({
          id: 'u1',
          email: 'a@b.com',
          onboarded: true,
          target_roles: ['data_dev'],
        }),
      ),
    );
    server.use(
      http.patch('*/api/v1/entries/:entryId', async () => {
        await delay('infinite');
        return HttpResponse.json({});
      }),
    );
    mockKnowledge.reset();
    const entryId = mockKnowledge.state.entries[0]!.id!;
    renderWithProviders(<EntryEditor entryId={entryId} />);
    const save = await screen.findByTestId('save');
    expect(save.textContent).toBe('保存');
    expect(save.getAttribute('aria-busy')).toBeNull();
    fireEvent.click(save);
    await waitFor(() => {
      const node = screen.getByTestId('save');
      expect(node.textContent).toBe('保存中…');
      expect(node.getAttribute('aria-busy')).toBe('true');
    });
    expect(screen.getByTestId('save').getAttribute('aria-busy')).toBe('true');
  });

  it('首屏 loading 外包 status，EmptyState 仍输出 common.loading', () => {
    render(<Loading />);
    const status = screen.getByRole('status');
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(status.textContent).toContain(LOADING);
    expect(status.querySelector('[data-copy-key="common.loading"]')?.textContent).toBe(LOADING);
  });
});
