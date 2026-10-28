// @vitest-environment jsdom
/**
 * AC-G-6 运行时：知识库、对话、设置主页面只请求 /api/v1，不直连 *.supabase.co。
 * 用 MSW onUnhandledRequest 收集请求。桩 handler 会先吃掉 /api/v1，所以这里换成不会命中的 sink，让页面请求都变成 unhandled。
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { allHandlers } from '@/mocks';
import { server } from '@/mocks/node';
import { renderWithProviders } from './components/render-with-providers';

const nav = vi.hoisted(() => ({ pathname: '/knowledge' }));

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => nav.pathname,
  useParams: () => ({}),
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    prefetch: () => undefined,
  }),
}));

import { ChatShell } from '@/app/chat/_components/ChatShell';
import { ChatThread } from '@/app/chat/_components/ChatThread';
import { EntryList } from '@/app/knowledge/_components/EntryList';
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import SettingsLayout from '@/app/settings/layout';
import SettingsPage from '@/app/settings/page';

type Strategy = 'error' | 'warn' | 'bypass' | ((request: Request) => void);

const seen: string[] = [];

function listenStrategy(): { onUnhandledRequest: Strategy } {
  return (server as unknown as { resolvedOptions: { onUnhandledRequest: Strategy } })
    .resolvedOptions;
}

/** 相对路径经 setup.ts 补成 http://localhost。允许的只有本机 /api/v1。 */
function violations(urls: readonly string[]): string[] {
  return urls.filter((raw) => {
    if (/service_role/i.test(raw) || /supabase\.co/i.test(raw)) return true;
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return !/^\/api\/v1(?:$|[/?#])/.test(raw);
    }
    const host = url.hostname.toLowerCase();
    if (host === 'supabase.co' || host.endsWith('.supabase.co')) return true;
    if (host !== 'localhost' && host !== '127.0.0.1') return true;
    return !/^\/api\/v1(?:$|[/?#])/.test(url.pathname);
  });
}

async function requestsAfterRender(): Promise<string[]> {
  await waitFor(() => {
    expect(seen.length).toBeGreaterThan(0);
  });
  let stable = 0;
  let prev = -1;
  while (stable < 3) {
    if (seen.length === prev) stable += 1;
    else {
      stable = 0;
      prev = seen.length;
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  return [...seen];
}

beforeAll(() => {
  server.resetHandlers(http.get('http://127.0.0.1/__ac-g6-sink__', () => HttpResponse.json({})));
  listenStrategy().onUnhandledRequest = (request) => {
    seen.push(request.url);
  };
});

beforeEach(() => {
  seen.length = 0;
});

afterEach(() => {
  cleanup();
});

afterAll(() => {
  server.resetHandlers(...allHandlers);
  listenStrategy().onUnhandledRequest = 'error';
});

describe('AC-G-6 runtime network', () => {
  it('AC-G-6 知识库主页面请求只走 /api/v1，不直连 *.supabase.co', async () => {
    nav.pathname = '/knowledge';
    renderWithProviders(
      <KnowledgeShell>
        <EntryList />
      </KnowledgeShell>,
    );
    const urls = await requestsAfterRender();
    expect(violations(urls)).toEqual([]);
    expect(urls.every((raw) => new URL(raw).pathname.startsWith('/api/v1'))).toBe(true);
  });

  it('AC-G-6 对话主页面请求只走 /api/v1，不直连 *.supabase.co', async () => {
    nav.pathname = '/chat';
    renderWithProviders(
      <ChatShell>
        <ChatThread />
      </ChatShell>,
    );
    const urls = await requestsAfterRender();
    expect(violations(urls)).toEqual([]);
    expect(urls.every((raw) => new URL(raw).pathname.startsWith('/api/v1'))).toBe(true);
  });

  it('AC-G-6 设置主页面请求只走 /api/v1，不直连 *.supabase.co', async () => {
    nav.pathname = '/settings';
    renderWithProviders(
      <SettingsLayout>
        <SettingsPage />
      </SettingsLayout>,
    );
    const urls = await requestsAfterRender();
    expect(violations(urls)).toEqual([]);
    expect(urls.every((raw) => new URL(raw).pathname.startsWith('/api/v1'))).toBe(true);
  });
});
