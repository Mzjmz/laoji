// @vitest-environment jsdom
/** Q13-10 P07：查询框可清空。有输入才显示；点击清空并聚焦，不发检索。 */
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

let sent: Record<string, unknown>[] = [];
beforeEach(() => {
  server.use(...knowledgeHandlers);
  mockKnowledge.reset();
  sent = [];
  server.events.on('request:start', async ({ request }) => {
    if (new URL(request.url).pathname.endsWith('/search')) sent.push(await request.clone().json());
  });
});
afterEach(() => {
  cleanup();
  server.events.removeAllListeners();
});

const input = () => screen.getByTestId('search-input') as HTMLInputElement;
const clearBtn = () => screen.getByRole('button', { name: '清空' });

describe('P07 查询框可清空', () => {
  it('P07 查询框可清空：无输入不显示，有文字或空白才显示', () => {
    renderWithProviders(<SearchScreen />);
    expect(screen.queryByRole('button', { name: '清空' })).toBeNull();
    fireEvent.change(input(), { target: { value: '数据倾斜' } });
    expect(clearBtn()).toBeTruthy();
    fireEvent.change(input(), { target: { value: '' } });
    expect(screen.queryByRole('button', { name: '清空' })).toBeNull();
    fireEvent.change(input(), { target: { value: '  ' } });
    expect(clearBtn()).toBeTruthy();
    expect(sent).toEqual([]);
  });

  it('P07 查询框可清空：点击清空输入并聚焦，不发检索请求，触控目标至少 44px', async () => {
    renderWithProviders(<SearchScreen />);
    fireEvent.change(input(), { target: { value: '数据倾斜' } });
    const clear = clearBtn();
    expect(clear.getAttribute('aria-label')).toBe('清空');
    expect(clear.getAttribute('type')).toBe('button');
    expect(clear.className).toContain('h-11');
    expect(clear.className).toContain('w-11');
    expect(clear.className).toContain('min-h-11');
    fireEvent.click(clear);
    expect(input().value).toBe('');
    expect(document.activeElement).toBe(input());
    expect(screen.queryByRole('button', { name: '清空' })).toBeNull();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(sent).toEqual([]);
  });

  it('P07 查询框可清空：已检索后再清空不追加请求，已有结果保留', async () => {
    const [sp] = await k.listSpaces();
    await k.createEntry({ space_id: sp!.id!, title: 'Hive 数据倾斜', content_md: '数据倾斜' });
    renderWithProviders(<SearchScreen />);
    fireEvent.change(input(), { target: { value: '数据倾斜' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('search-submit'));
    });
    await screen.findByTestId('search-hit');
    await waitFor(() => expect(sent).toHaveLength(1));
    fireEvent.click(clearBtn());
    expect(input().value).toBe('');
    expect(document.activeElement).toBe(input());
    expect(screen.getByTestId('search-hit').textContent).toContain('Hive 数据倾斜');
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ query: '数据倾斜' });
  });
});
