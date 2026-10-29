// @vitest-environment jsdom
/** T42-11：检索框有名称，结果数走 aria-live，筛选可用方向键。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { server } from '@/mocks/node';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import * as k from '@/lib/knowledge/api';
import { renderWithProviders } from './render-with-providers';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/knowledge/search',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
import { SearchScreen } from '@/app/knowledge/search/_components/SearchScreen';

beforeEach(() => {
  server.use(...knowledgeHandlers);
  mockKnowledge.reset();
});
afterEach(() => cleanup());

const live = () => document.querySelector('[data-page="P07"] [aria-live="polite"]');

const searchFor = async (q: string) => {
  fireEvent.change(screen.getByTestId('search-input'), { target: { value: q } });
  await act(async () => {
    fireEvent.click(screen.getByTestId('search-submit'));
  });
};

describe('T42-11 检索无障碍', () => {
  it('搜索框的名称来自「搜索」，结果数变化写入 aria-live', async () => {
    const [sp] = await k.listSpaces();
    await k.createEntry({
      space_id: sp!.id!,
      title: '播报词甲',
      content_md: '播报词甲',
      difficulty: 'junior',
    });
    await k.createEntry({
      space_id: sp!.id!,
      title: '播报词乙',
      content_md: '播报词乙',
      difficulty: 'mid',
    });
    renderWithProviders(<SearchScreen />);
    const box = screen.getByRole('textbox', { name: '搜索' });
    expect(box).toBe(screen.getByTestId('search-input'));
    expect(box.getAttribute('aria-label')).toBe('搜索');
    const labels = (box as HTMLInputElement).labels;
    expect(labels?.length).toBe(1);
    expect(labels?.[0]?.textContent?.trim()).toBe('搜索');
    expect(live()?.textContent).toBe('');
    expect(live()?.getAttribute('aria-atomic')).toBe('true');

    await searchFor('播报词');
    await waitFor(() => expect(live()?.textContent).toBe('共 2 条 · 混合检索'));
    expect(screen.getByTestId('search-summary').textContent).toBe('共 2 条 · 混合检索');

    fireEvent.click(screen.getByRole('button', { name: '初级' }));
    await waitFor(() => expect(live()?.textContent).toBe('共 1 条 · 混合检索'));
    expect(screen.getByTestId('search-summary').textContent).toBe('共 1 条 · 混合检索');

    fireEvent.click(screen.getByRole('button', { name: '高级' }));
    await waitFor(() => expect(live()?.textContent).toBe('共 0 条 · 混合检索'));
    expect(screen.queryByTestId('search-summary')).toBeNull();
  });

  it('难度方向键只移动焦点，排序方向键换选项，Enter 与 Space 仍是按钮', async () => {
    renderWithProviders(<SearchScreen />);
    const junior = screen.getByRole('button', { name: '初级' });
    const mid = screen.getByRole('button', { name: '中级' });
    const relevance = screen.getByRole('button', { name: '相关度' });
    const updated = screen.getByRole('button', { name: '最近更新' });
    expect(junior.tagName).toBe('BUTTON');
    expect(updated.tagName).toBe('BUTTON');

    junior.focus();
    fireEvent.keyDown(junior, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(mid);
    expect(junior.getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('search-filters').dataset.difficulty).toBe('any');

    fireEvent.keyDown(mid, { key: 'Enter' });
    fireEvent.keyDown(mid, { key: ' ' });
    expect(mid.getAttribute('aria-pressed')).toBe('false');

    relevance.focus();
    fireEvent.keyDown(relevance, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(updated);
    expect(updated.getAttribute('aria-pressed')).toBe('true');
    expect(relevance.getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('search-filters').dataset.sort).toBe('updated');

    fireEvent.keyDown(updated, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(relevance);
    expect(relevance.getAttribute('aria-pressed')).toBe('true');
  });
});
