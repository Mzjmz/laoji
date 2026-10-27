// @vitest-environment jsdom
/**
 * AC-03-2 跳过引导：只建读书空间，P04 空态，再次登录不再进入引导，skipped 只报一次。
 * 新账号没有知识库演示种子（那份种子是列表夹具，不是这个用户的空间）。
 * 和 PRD v2.7 / openapi 不一致时用 it.fails 锁住，不改产品代码。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { server } from '@/mocks/node';
import { MOCK_OTP, authHandlers, mockAuth } from '@/mocks/fe-b-auth';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import { getMe, logout, sendOtp, verifyOtp } from '@/lib/auth/api';
import { listCategories, listSpaces } from '@/lib/knowledge/api';
import { setAccessToken } from '@/lib/api/session';
import { _resetTrack } from '@/lib/track';
import * as track from '@/lib/track';
import { renderWithProviders } from './render-with-providers';

const replace = vi.fn();
const nav = { path: '/onboarding' };
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace, push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => nav.path,
  useSearchParams: () => new URLSearchParams(),
}));
import { OnboardingScreen } from '@/app/onboarding/_components/OnboardingScreen';
import { LoginScreen } from '@/app/login/_components/LoginScreen';
import { RouteGuard } from '@/components/shell/RouteGuard';
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import { EntryList } from '@/app/knowledge/_components/EntryList';

const onboardingBodies: { roles?: string[] }[] = [];

/** 演示种子是全局夹具。跳过引导的新用户从空库开始，避免把「数据开发」算进本次创建。 */
function emptyLibrary() {
  const st = mockKnowledge.state;
  st.spaces.splice(0);
  st.categories.splice(0);
  st.entries.splice(0);
}

async function loginNewUser() {
  await sendOtp('new@example.com', 'v1');
  const result = await verifyOtp('new@example.com', MOCK_OTP, 'v1');
  expect(result.is_new_user).toBe(true);
  expect(result.onboarded).toBe(false);
}

async function clickSkip() {
  fireEvent.click(screen.getByTestId('onboarding-skip'));
  await waitFor(() => expect(replace).toHaveBeenCalledWith('/knowledge'));
}

beforeEach(() => {
  server.use(...authHandlers, ...knowledgeHandlers);
  mockAuth.reset();
  mockKnowledge.reset();
  emptyLibrary();
  setAccessToken(null);
  localStorage.clear();
  sessionStorage.clear();
  replace.mockReset();
  nav.path = '/onboarding';
  onboardingBodies.length = 0;
  _resetTrack();
  server.events.on('request:start', async ({ request }) => {
    const url = new URL(request.url);
    if (url.pathname.endsWith('/me/onboarding'))
      onboardingBodies.push(await request.clone().json());
  });
});
afterEach(() => {
  cleanup();
  server.events.removeAllListeners();
  vi.restoreAllMocks();
  _resetTrack();
});

describe('AC-03-2 跳过引导', () => {
  it('AC-03-2 跳过只创建读书空间，不建岗位空间和分类', async () => {
    await loginNewUser();
    renderWithProviders(<OnboardingScreen />);
    await clickSkip();

    await waitFor(() => expect(onboardingBodies).toEqual([{ roles: [] }]));
    const spaces = await listSpaces();
    expect(spaces.map((s) => s.type)).toEqual(['reading']);
    expect(spaces.map((s) => s.name)).toEqual(['读书']);
    expect(spaces.map((s) => s.is_system)).toEqual([true]);
    expect(spaces.map((s) => s.entry_count)).toEqual([0]);
    expect(await listCategories(spaces[0]!.id!)).toEqual([]);
    expect(mockKnowledge.state.entries.filter((e) => !e.deleted)).toEqual([]);
    expect(mockAuth.user('new@example.com')).toEqual({ onboarded: true, roles: [] });
    expect((await getMe()).onboarded).toBe(true);
    expect((await getMe()).target_roles).toEqual([]);
  });

  it('AC-03-2 跳过只上报一次 onboarding_complete，且 skipped 为 true', async () => {
    const spy = vi.spyOn(track, 'track');
    await loginNewUser();
    renderWithProviders(<OnboardingScreen />);
    await clickSkip();
    const skipped = () => spy.mock.calls.filter((call) => call[0] === 'onboarding_complete');
    expect(skipped()).toEqual([['onboarding_complete', { roles: [], skipped: true }]]);

    await waitFor(() =>
      expect((screen.getByTestId('onboarding-skip') as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(screen.getByTestId('onboarding-skip'));
    await waitFor(() => expect(replace).toHaveBeenCalledTimes(2));
    expect(replace).toHaveBeenNthCalledWith(2, '/knowledge');
    expect(skipped()).toHaveLength(1);
    expect(onboardingBodies).toEqual([{ roles: [] }, { roles: [] }]);
  });

  it('AC-03-2 跳过后 P04 只有读书空间，条目为空态', async () => {
    await loginNewUser();
    renderWithProviders(<OnboardingScreen />);
    await clickSkip();
    cleanup();

    nav.path = '/knowledge';
    renderWithProviders(
      <KnowledgeShell>
        <EntryList />
      </KnowledgeShell>,
    );

    expect(await screen.findByText('当前分类还没有条目')).toBeTruthy();
    const page = document.querySelector('[data-page="P04"]');
    expect(page).not.toBeNull();
    expect(page?.querySelector('[data-cell="S5"]')).not.toBeNull();
    expect(screen.queryByTestId('entry-card')).toBeNull();
    expect(screen.queryByText('还没有空间，先建一个吧')).toBeNull();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('读书');
    const items = screen.getAllByTestId('space-item');
    expect(items).toHaveLength(1);
    expect(items[0]?.textContent).toContain('读书');
    expect(items[0]?.textContent).toContain('系统空间');
    expect(items[0]?.textContent).toContain('0');
    expect(screen.queryByTestId('category-item')).toBeNull();
    expect(screen.getByTestId('first-entry')).toBeTruthy();
  });

  it('AC-03-2 再次登录 me.onboarded=true 不再进入引导', async () => {
    await loginNewUser();
    renderWithProviders(<OnboardingScreen />);
    await clickSkip();
    expect((await getMe()).onboarded).toBe(true);
    await logout();
    cleanup();
    replace.mockReset();

    // 发码冷却 60 秒。把 mock 时钟拨过冷却，才能走下一次登录。
    mockAuth.setClock(() => Date.now() + 120_000);
    nav.path = '/login';
    renderWithProviders(<LoginScreen />);
    fireEvent.click(screen.getByTestId('terms'));
    fireEvent.click(screen.getByTestId('email-login'));
    await waitFor(() =>
      expect((screen.getByTestId('send-code') as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.change(screen.getByTestId('email'), { target: { value: 'new@example.com' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('send-code'));
    });
    fireEvent.change(screen.getByTestId('code'), { target: { value: MOCK_OTP } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('submit'));
    });
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/knowledge'));
    expect(replace).not.toHaveBeenCalledWith('/onboarding');
    expect(screen.queryByTestId('onboarding-skip')).toBeNull();
    expect(screen.queryByRole('heading', { name: '嗨，先选一下你的目标岗位' })).toBeNull();
    expect((await getMe()).onboarded).toBe(true);

    cleanup();
    replace.mockReset();
    nav.path = '/knowledge';
    renderWithProviders(
      <RouteGuard>
        <p>知识库已登录</p>
      </RouteGuard>,
    );
    expect(await screen.findByText('知识库已登录')).toBeTruthy();
    expect(replace).not.toHaveBeenCalled();

    cleanup();
    replace.mockReset();
    nav.path = '/onboarding';
    renderWithProviders(
      <RouteGuard>
        <OnboardingScreen />
      </RouteGuard>,
    );
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/knowledge'));
    expect(screen.queryByTestId('onboarding-skip')).toBeNull();
  });
});
