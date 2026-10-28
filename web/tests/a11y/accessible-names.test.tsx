// @vitest-environment jsdom
/**
 * Q19-07 / §5 可访问性：P01、P03、P04、P07、P12、P13、P14、prep-01 的首屏。
 * 每个 role=button / link / textbox / checkbox 都有非空可访问名称。
 * 图标按钮（去掉图标后没有文字）必须带 aria-label。缺名时只用页面规格里的词。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { createConversation } from '@/lib/chat/api';
import { mockPrep } from '@/mocks/fe-a-prep';
import { renderWithProviders } from '../components/render-with-providers';

const search = new URLSearchParams();
let pathname = '/knowledge';
vi.mock('next/navigation', () => ({
  useSearchParams: () => search,
  usePathname: () => pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: () => {}, prefetch: () => {} }),
}));

import { LoginScreen } from '@/app/login/_components/LoginScreen';
import { OnboardingScreen } from '@/app/onboarding/_components/OnboardingScreen';
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import { EntryList } from '@/app/knowledge/_components/EntryList';
import { SearchScreen } from '@/app/knowledge/search/_components/SearchScreen';
import { ChatShell } from '@/app/chat/_components/ChatShell';
import { ChatThread } from '@/app/chat/_components/ChatThread';
import { ReadingScreen } from '@/app/reading/_components/ReadingScreen';
import SettingsLayout from '@/app/settings/layout';
import SettingsPage from '@/app/settings/page';
import { PrepApp } from '@/components/prep/PrepApp';

const ROLES = ['button', 'link', 'textbox', 'checkbox'] as const;
const ME = {
  id: 'u1',
  email: 'demo@example.com',
  nickname: '老己',
  onboarded: true,
  target_roles: ['data_dev'],
};

function desktop() {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1280 });
}

function resetSearch() {
  for (const key of [...search.keys()]) search.delete(key);
}

/** 去掉图标和 aria-hidden 之后没有字母或数字，就是图标按钮。 */
function iconButton(el: HTMLElement): boolean {
  const clone = el.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('img, svg, [aria-hidden="true"]').forEach((node) => node.remove());
  return !/[0-9A-Za-z\u4e00-\u9fff]/.test((clone.textContent ?? '').replace(/\s+/g, ''));
}

function where(el: HTMLElement): string {
  const page = el.closest('[data-page]')?.getAttribute('data-page') ?? '';
  const testId = el.getAttribute('data-testid') ?? '';
  const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 24);
  return [page, testId, text].filter(Boolean).join(' ') || el.tagName.toLowerCase();
}

function issues(): string[] {
  const out: string[] = [];
  for (const role of ROLES) {
    for (const el of screen.queryAllByRole(role, { name: (name) => name.trim() === '' })) {
      out.push(`${role} 没有可访问名称 ${where(el)}`);
    }
  }
  for (const el of screen.queryAllByRole('button')) {
    if (!iconButton(el)) continue;
    if ((el.getAttribute('aria-label') ?? '').trim()) continue;
    out.push(`图标按钮缺少 aria-label ${where(el)}`);
  }
  return out;
}

async function settled(marker: string) {
  await waitFor(() => expect(document.querySelector(marker)).toBeTruthy());
  await waitFor(() => {
    expect(document.querySelector('[data-testid*="skeleton"]')).toBeNull();
  });
}

beforeEach(() => {
  desktop();
  resetSearch();
  pathname = '/knowledge';
  server.use(http.get('*/api/v1/me', () => HttpResponse.json(ME)));
});
afterEach(() => cleanup());

describe('首屏可访问名称', () => {
  it('P01 登录首屏的按钮、链接、输入框和复选框都有可访问名称', async () => {
    pathname = '/login';
    renderWithProviders(<LoginScreen />);
    await settled('[data-page="P01"]');
    expect(screen.getByRole('checkbox', { name: /我已阅读并同意/ })).toBeTruthy();
    expect(issues()).toEqual([]);
  });

  it('P03 引导首屏的按钮、链接、输入框和复选框都有可访问名称', async () => {
    pathname = '/onboarding';
    renderWithProviders(<OnboardingScreen />);
    await settled('[data-page="P03"]');
    expect(screen.getAllByRole('checkbox').length).toBeGreaterThan(0);
    expect(issues()).toEqual([]);
  });

  it('P04 知识库首屏的按钮、链接、输入框和复选框都有可访问名称', async () => {
    pathname = '/knowledge';
    renderWithProviders(
      <KnowledgeShell>
        <EntryList />
      </KnowledgeShell>,
    );
    await settled('[data-page="P04"]');
    expect(screen.getByRole('button', { name: '重命名 数据建模' })).toBeTruthy();
    expect(issues()).toEqual([]);
  });

  it('P07 搜索首屏的按钮、链接、输入框和复选框都有可访问名称', async () => {
    pathname = '/knowledge/search';
    search.set('q', '倾斜');
    renderWithProviders(
      <KnowledgeShell>
        <SearchScreen />
      </KnowledgeShell>,
    );
    await settled('[data-page="P07"]');
    expect(screen.getByRole('button', { name: '清空' })).toBeTruthy();
    expect(issues()).toEqual([]);
  });

  it('P12 对话首屏的按钮、链接、输入框和复选框都有可访问名称', async () => {
    pathname = '/chat';
    const conv = await createConversation({ type: 'chat', use_kb: false });
    search.set('c', conv.id ?? '');
    renderWithProviders(
      <ChatShell>
        <ChatThread />
      </ChatShell>,
    );
    await settled('[data-page="P12"]');
    expect(screen.getByRole('button', { name: '会话菜单' })).toBeTruthy();
    expect(issues()).toEqual([]);
  });

  it('P13 读书首屏的按钮、链接、输入框和复选框都有可访问名称', async () => {
    pathname = '/reading';
    const conv = await createConversation({
      type: 'reading',
      book_title: '虚构之书',
      book_author: '甲',
    });
    search.set('c', conv.id ?? '');
    renderWithProviders(<ReadingScreen />);
    await settled('[data-page="P13"]');
    expect(screen.getByRole('button', { name: '会话菜单' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '存入知识库' })).toBeTruthy();
    expect(issues()).toEqual([]);
  });

  it('P14 设置首屏的按钮、链接、输入框和复选框都有可访问名称', async () => {
    pathname = '/settings';
    renderWithProviders(
      <SettingsLayout>
        <SettingsPage />
      </SettingsLayout>,
    );
    await screen.findByRole('textbox', { name: '昵称' });
    expect(issues()).toEqual([]);
  });

  it('prep-01 岗位解析首屏的按钮、链接、输入框和复选框都有可访问名称', async () => {
    pathname = '/prep';
    mockPrep.seed({ title: '数据开发', company: '虚构公司' });
    renderWithProviders(<PrepApp view="analysis" pollMs={60_000} />);
    await settled('[data-testid="prep-app"]');
    expect(screen.getByRole('button', { name: '更多操作' })).toBeTruthy();
    expect(issues()).toEqual([]);
  });
});
