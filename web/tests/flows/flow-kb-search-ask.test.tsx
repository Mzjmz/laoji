// @vitest-environment jsdom
/** Q18-10 知识库主流程：新建空间、抽屉直接保存、检索高亮、无结果去问、问老己流式引用。RTL + MSW，不走 Playwright。 */
import {
  useEffect,
  useState,
  type AnchorHTMLAttributes,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { mockKnowledge } from '@/mocks/fe-b-knowledge';
import { renderWithProviders } from '../components/render-with-providers';

const ME = { id: 'u1', email: 'a@b.com', onboarded: true, target_roles: ['data_dev'] };
const ENTRY_TITLE = '数据倾斜怎么处理';
const ENTRY_BODY = '数据倾斜出现在 shuffle 之后。';

let pathname = '/knowledge';
let search = new URLSearchParams();
const listeners = new Set<() => void>();

function go(href: string) {
  const url = new URL(href, 'http://localhost');
  pathname = url.pathname;
  search = new URLSearchParams(url.search);
  listeners.forEach((fn) => fn());
}

function useFlowNav() {
  const [, bump] = useState(0);
  useEffect(() => {
    const fn = () => bump((n) => n + 1);
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  }, []);
  return { pathname, search };
}

vi.mock('next/navigation', () => ({
  usePathname: () => useFlowNav().pathname,
  useSearchParams: () => useFlowNav().search,
  useParams: () => {
    const id = useFlowNav().pathname.match(/^\/knowledge\/entries\/([^/]+)/)?.[1] ?? '';
    return { id };
  },
  useRouter: () => ({
    push: (href: string) => go(href),
    replace: (href: string) => go(href),
    refresh: () => undefined,
    prefetch: () => undefined,
  }),
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    onClick,
    ...rest
  }: {
    href: string;
    children?: ReactNode;
    onClick?: (event: MouseEvent<HTMLAnchorElement>) => void;
  } & AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a
      href={typeof href === 'string' ? href : ''}
      {...rest}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        event.preventDefault();
        if (typeof href === 'string') go(href);
      }}
    >
      {children}
    </a>
  ),
}));

import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import KnowledgePage from '@/app/knowledge/page';
import SearchPage from '@/app/knowledge/search/page';
import EntryDetailPage from '@/app/knowledge/entries/[id]/page';
import EntryEditPage from '@/app/knowledge/entries/[id]/edit/page';

function KnowledgePages() {
  const { pathname: path } = useFlowNav();
  if (path.startsWith('/knowledge/search')) return <SearchPage />;
  if (/^\/knowledge\/entries\/[^/]+\/edit\/?$/.test(path)) return <EntryEditPage />;
  if (/^\/knowledge\/entries\/[^/]+\/?$/.test(path)) return <EntryDetailPage />;
  return <KnowledgePage />;
}

function renderFlow() {
  return renderWithProviders(
    <KnowledgeShell>
      <KnowledgePages />
    </KnowledgeShell>,
  );
}

async function createWarehouse() {
  fireEvent.click(await screen.findByTestId('nav-create-space'));
  const dialog = await screen.findByRole('dialog', { name: '新建空间' });
  fireEvent.change(within(dialog).getByTestId('space-name'), { target: { value: '数据仓库' } });
  fireEvent.click(within(dialog).getByTestId('create-space-submit'));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '新建空间' })).toBeNull());
  await screen.findByTestId('kb-crumb');
  expect(screen.getByTestId('kb-crumb').textContent).toBe('数据仓库');
}

async function saveDirect(title: string, body: string) {
  fireEvent.click(screen.getByTestId('open-drawer'));
  const drawer = await screen.findByRole('dialog', { name: '录入' });
  fireEvent.change(within(drawer).getByTestId('drawer-title'), { target: { value: title } });
  fireEvent.change(within(drawer).getByTestId('drawer-text'), { target: { value: body } });
  const save = within(drawer).getByTestId('direct-save');
  expect(save.textContent).toBe('直接保存');
  await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(save);
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '录入' })).toBeNull());
  expect(await screen.findByText('已保存')).toBeTruthy();
  const card = await screen.findByTestId('entry-card');
  expect(card.textContent).toContain(title);
  return card;
}

async function searchFor(q: string) {
  fireEvent.click(await screen.findByTestId('to-search'));
  const input = await screen.findByTestId('search-input');
  fireEvent.change(input, { target: { value: q } });
  fireEvent.click(screen.getByTestId('search-submit'));
}

beforeEach(() => {
  pathname = '/knowledge';
  search = new URLSearchParams();
  localStorage.clear();
  mockKnowledge.reset();
  server.use(http.get('*/api/v1/me', () => HttpResponse.json(ME)));
});

afterEach(() => {
  cleanup();
});

describe('Q18-10 知识库检索与问老己主流程', () => {
  it('AC-04-1 AC-05-1 新建同名空间提示 space.name_exists，直接保存后进列表，空标题不能保存', async () => {
    renderFlow();
    await createWarehouse();
    fireEvent.click(screen.getByTestId('nav-create-space'));
    const dialog = await screen.findByRole('dialog', { name: '新建空间' });
    fireEvent.change(within(dialog).getByTestId('space-name'), { target: { value: '数据仓库' } });
    fireEvent.click(within(dialog).getByTestId('create-space-submit'));
    const err = await within(dialog).findByTestId('space-error');
    expect(err.getAttribute('data-copy-key')).toBe('space.name_exists');
    expect(err.textContent).toBe('空间名已存在');
    expect((within(dialog).getByTestId('create-space-submit') as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(
      screen.getAllByTestId('space-item').filter((el) => el.textContent?.includes('数据仓库')),
    ).toHaveLength(1);
    fireEvent.change(within(dialog).getByTestId('space-name'), { target: { value: '数据仓库二' } });
    expect(within(dialog).queryByTestId('space-error')).toBeNull();
    expect((within(dialog).getByTestId('create-space-submit') as HTMLButtonElement).disabled).toBe(
      false,
    );
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '新建空间' })).toBeNull());

    const card = await saveDirect(ENTRY_TITLE, ENTRY_BODY);
    expect(screen.queryByText('星型模型和雪花模型的区别')).toBeNull();
    fireEvent.click(within(card).getByRole('link', { name: ENTRY_TITLE }));
    expect((await screen.findByTestId('detail-title')).textContent).toContain(ENTRY_TITLE);
    fireEvent.click(screen.getByTestId('edit'));
    const title = (await screen.findByTestId('title')) as HTMLInputElement;
    await waitFor(() => expect(title.value).toBe(ENTRY_TITLE));
    fireEvent.change(title, { target: { value: '   ' } });
    expect((screen.getByTestId('save') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('title-required').textContent).toBe('标题必填');
  });

  it('AC-07-1 搜索「数据倾斜」结果出现并高亮，命中后可问老己', async () => {
    renderFlow();
    await createWarehouse();
    await saveDirect(ENTRY_TITLE, ENTRY_BODY);
    await searchFor('数据倾斜');
    const hit = await screen.findByTestId('search-hit');
    expect(hit.textContent).toContain(ENTRY_TITLE);
    expect(hit.textContent).toContain('数据仓库');
    expect(hit.querySelector('mark')?.textContent).toBe('数据倾斜');
    const ask = screen.getByTestId('ask-laoji');
    expect(ask.textContent).toContain('问老己');
    expect(ask.getAttribute('href')).toBe(`/chat?q=${encodeURIComponent('数据倾斜')}`);
  });

  it('AC-07-3 AC-08-1 AC-08-8 无结果显示去问 AI 与问老己，流式回答带 [n] 和免责声明', async () => {
    renderFlow();
    expect(await screen.findByRole('heading', { name: '问老己' })).toBeTruthy();
    expect(document.querySelector('[data-copy-key="ai.disclaimer"]')?.textContent).toBe(
      'AI 生成，仅供参考',
    );
    const q = '没有这座桥';
    await searchFor(q);
    expect(await screen.findByText(`没找到「${q}」，试试换个说法，或者用 AI 问答`)).toBeTruthy();
    expect(document.querySelector('[data-cell="S9"]')).not.toBeNull();
    const askAi = screen.getByTestId('ask-ai');
    expect(askAi.textContent).toBe('去问 AI');
    expect(askAi.getAttribute('href')).toBe(`/chat?q=${encodeURIComponent(q)}`);
    expect(screen.getByRole('heading', { name: '问老己' })).toBeTruthy();

    fireEvent.change(screen.getByTestId('composer'), { target: { value: '数据倾斜怎么办' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() =>
      expect(document.querySelectorAll('article[data-role="assistant"]')).toHaveLength(1),
    );
    const bubble = document.querySelector('article[data-role="assistant"]');
    const cites = [...(bubble?.querySelectorAll('a[data-cite]') ?? [])];
    expect(cites.length).toBeGreaterThanOrEqual(1);
    expect(cites.length).toBeLessThanOrEqual(5);
    expect(cites[0]?.textContent).toBe('[1]');
    expect(cites[0]?.getAttribute('href') ?? '').toMatch(/^\/knowledge\/entries\//);
    expect(document.querySelectorAll('[data-copy-key="ai.disclaimer"]')).toHaveLength(1);
    expect(document.querySelector('[data-copy-key="ai.disclaimer"]')?.textContent).toBe(
      'AI 生成，仅供参考',
    );
  });
});
