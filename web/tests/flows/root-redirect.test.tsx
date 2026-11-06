// @vitest-environment jsdom
/**
 * T63-02：根路径服务端 redirect(ROUTES.knowledge)。
 * 三种落点复用 /knowledge 的 RouteGuard（MSW）。不新写守卫。
 * 已登录已引导留在 /knowledge；未登录去 /login?next=；未引导去 /onboarding。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { cleanup, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { err, MOCK_BASE } from '@/mocks/utils';
import { setAccessToken } from '@/lib/api/session';
import { loginHref, ROUTES } from '@/lib/auth/routes';
import { renderWithProviders } from '../components/render-with-providers';

const harness = vi.hoisted(() => {
  const redirect = vi.fn((url: string): never => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  });
  const replace = vi.fn();
  const nav = { path: '/knowledge' };
  return { redirect, replace, nav };
});

vi.mock('next/navigation', () => ({
  redirect: (url: string) => harness.redirect(url),
  useRouter: () => ({ replace: harness.replace, push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => harness.nav.path,
  useSearchParams: () => new URLSearchParams(),
}));

import Home from '@/app/page';
import { RouteGuard } from '@/components/shell/RouteGuard';

const WEB_SRC = path.resolve(__dirname, '../../src');

function filesWith(dir: string, needle: string): string[] {
  const hits: string[] = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) hits.push(...filesWith(full, needle));
    else if (
      /\.(?:[cm]?[jt]sx?)$/.test(ent.name) &&
      fs.readFileSync(full, 'utf8').includes(needle)
    ) {
      hits.push(path.relative(WEB_SRC, full).replaceAll('\\', '/'));
    }
  }
  return hits;
}

function profile(onboarded: boolean) {
  return HttpResponse.json({
    id: 'mock-user',
    email: onboarded ? 'old@example.com' : 'new@example.com',
    nickname: null,
    avatar_file_id: null,
    avatar_url: null,
    target_roles: onboarded ? ['dw'] : [],
    onboarded,
    created_at: '2026-01-01T00:00:00.000Z',
  });
}

function stubMe(onboarded: boolean | 'anon') {
  server.use(
    http.get(`${MOCK_BASE}/me`, () =>
      onboarded === 'anon' ? err(401, 'UNAUTHORIZED') : profile(onboarded),
    ),
    http.post(`${MOCK_BASE}/auth/refresh`, () => err(401, 'UNAUTHORIZED')),
  );
}

function renderKnowledge() {
  window.history.replaceState(null, '', ROUTES.knowledge);
  harness.nav.path = ROUTES.knowledge;
  return renderWithProviders(
    <RouteGuard>
      <div data-testid="knowledge-landed">knowledge</div>
    </RouteGuard>,
  );
}

describe('T63-02 根路径跳转知识库', () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    harness.redirect.mockClear();
    harness.replace.mockClear();
    setAccessToken(null);
    window.history.replaceState(null, '', '/');
  });

  it('服务端 redirect(ROUTES.knowledge)，web/src 没有脚手架文案', () => {
    expect(() => Home()).toThrow(`NEXT_REDIRECT:${ROUTES.knowledge}`);
    expect(harness.redirect).toHaveBeenCalledTimes(1);
    expect(harness.redirect).toHaveBeenCalledWith(ROUTES.knowledge);
    expect(filesWith(WEB_SRC, 'FE-1 脚手架')).toEqual([]);
  });

  it('已登录已引导打开 / 落到 /knowledge', async () => {
    expect(() => Home()).toThrow(`NEXT_REDIRECT:${ROUTES.knowledge}`);
    stubMe(true);
    renderKnowledge();
    expect(await screen.findByTestId('knowledge-landed')).toBeTruthy();
    expect(harness.replace).not.toHaveBeenCalled();
  });

  it('未登录打开 / 落到 /login', async () => {
    expect(() => Home()).toThrow(`NEXT_REDIRECT:${ROUTES.knowledge}`);
    stubMe('anon');
    renderKnowledge();
    await waitFor(() => expect(harness.replace).toHaveBeenCalledWith(loginHref(ROUTES.knowledge)));
    expect(screen.queryByTestId('knowledge-landed')).toBeNull();
  });

  it('未引导打开 / 落到 /onboarding', async () => {
    expect(() => Home()).toThrow(`NEXT_REDIRECT:${ROUTES.knowledge}`);
    stubMe(false);
    renderKnowledge();
    await waitFor(() => expect(harness.replace).toHaveBeenCalledWith(ROUTES.onboarding));
    expect(screen.queryByTestId('knowledge-landed')).toBeNull();
  });
});
