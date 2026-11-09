// @vitest-environment jsdom
/**
 * 登录 → 邮箱验证码 → 引导 → 知识库栏 2（SpaceNav）的跨页主流程。
 * RTL + MSW，不用 Playwright。next/navigation 是 stub，replace/push 记入 navigation。
 * 新账号没有知识库演示种子：那份种子是列表夹具，不是这个用户的空间。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { server } from '@/mocks/node';
import { MOCK_OTP, authHandlers, mockAuth } from '@/mocks/fe-b-auth';
import { chatHandlers } from '@/mocks/fe-b-chat';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import { getMe, logout } from '@/lib/auth/api';
import { TERMS_VERSION } from '@/lib/terms';
import { getAccessToken, setAccessToken } from '@/lib/api/session';
import { _resetTrack } from '@/lib/track';
import { renderWithProviders } from '../components/render-with-providers';

const DW_CATEGORIES = [
  '建模理论',
  '分层设计',
  '维度建模',
  '指标体系',
  '数据治理',
  'OLAP（ClickHouse）',
  '项目经验',
];
const THIRTY_DAYS = 60 * 60 * 24 * 30;

const navigation: string[] = [];
const replace = vi.fn((path: string) => {
  navigation.push(path);
});
const push = vi.fn((path: string) => {
  navigation.push(path);
});
const nav = { path: '/login' };
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace, push, refresh: vi.fn() }),
  usePathname: () => nav.path,
  useSearchParams: () => new URLSearchParams(),
}));

import { LoginScreen } from '@/app/login/_components/LoginScreen';
import { OnboardingScreen } from '@/app/onboarding/_components/OnboardingScreen';
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import { EntryList } from '@/app/knowledge/_components/EntryList';
import { RouteGuard } from '@/components/shell/RouteGuard';

type Json = Record<string, unknown>;
const posts: { path: string; body: Json }[] = [];
const bodies = (suffix: string) => posts.filter((p) => p.path.endsWith(suffix)).map((p) => p.body);

let restoreCookie: (() => void) | null = null;

function emptyLibrary() {
  const st = mockKnowledge.state;
  st.spaces.splice(0);
  st.categories.splice(0);
  st.entries.splice(0);
}

function spyRefreshCookie() {
  const writes: string[] = [];
  const desc = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
  if (!desc?.get || !desc.set) throw new Error('document.cookie is missing');
  const get = desc.get;
  const set = desc.set;
  Object.defineProperty(document, 'cookie', {
    configurable: true,
    get: () => get.call(document),
    set: (value: string) => {
      writes.push(value);
      set.call(document, value);
    },
  });
  restoreCookie = () => {
    delete (document as { cookie?: string }).cookie;
    restoreCookie = null;
  };
  return writes;
}

function sendCodeSecondsLabel(): number | null {
  const matched = /^(\d+)s 后重发$/.exec(screen.getByTestId('send-code').textContent ?? '');
  return matched ? Number(matched[1]) : null;
}

/** 假时钟把 60 秒冷却走完：首个标签不超过 60，结束时是 0 且按钮可点。 */
async function finishSendCooldown() {
  let first: number | null = null;
  for (let i = 0; i < 10 && first === null; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    first = sendCodeSecondsLabel();
  }
  expect(first).not.toBeNull();
  expect(first!).toBeLessThanOrEqual(60);
  expect(first!).toBeGreaterThan(0);
  expect((screen.getByTestId('send-code') as HTMLButtonElement).disabled).toBe(true);

  let previous = first!;
  for (let step = 0; step < 60; step++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    const btn = screen.getByTestId('send-code') as HTMLButtonElement;
    const secs = sendCodeSecondsLabel();
    if (secs === null) {
      expect(previous).toBe(1);
      expect(btn.disabled).toBe(false);
      expect(btn.textContent).toBe('重新获取');
      return;
    }
    expect(secs).toBeLessThanOrEqual(60);
    expect(secs).toBe(previous - 1);
    expect(btn.disabled).toBe(true);
    previous = secs;
  }
  throw new Error('countdown did not reach 0');
}

async function loginWithCode(email: string) {
  renderWithProviders(<LoginScreen />);
  expect(document.querySelector('[data-page="P01"]')).not.toBeNull();
  fireEvent.click(screen.getByTestId('terms'));
  fireEvent.click(screen.getByTestId('email-login'));
  expect(screen.getByRole('dialog').querySelector('[data-page="P02"]')).not.toBeNull();
  await waitFor(() =>
    expect((screen.getByTestId('send-code') as HTMLButtonElement).disabled).toBe(false),
  );
  expect(screen.getByTestId('send-code').textContent).toBe('获取验证码');
  fireEvent.change(screen.getByTestId('email'), { target: { value: email } });
  vi.useFakeTimers({
    toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    now: Date.now(),
  });
  try {
    await act(async () => {
      fireEvent.click(screen.getByTestId('send-code'));
    });
    await finishSendCooldown();
  } finally {
    vi.useRealTimers();
  }
  const code = screen.getByTestId('code') as HTMLInputElement;
  expect(code.maxLength).toBe(6);
  expect(MOCK_OTP).toMatch(/^\d{6}$/);
  fireEvent.change(code, { target: { value: MOCK_OTP } });
  expect(code.value).toBe(MOCK_OTP);
  await act(async () => {
    fireEvent.click(screen.getByTestId('submit'));
  });
}

function renderKnowledge() {
  nav.path = '/knowledge';
  return renderWithProviders(
    <KnowledgeShell>
      <EntryList />
    </KnowledgeShell>,
  );
}

beforeEach(() => {
  server.use(...authHandlers, ...chatHandlers, ...knowledgeHandlers);
  mockAuth.reset();
  mockKnowledge.reset();
  setAccessToken(null);
  localStorage.clear();
  sessionStorage.clear();
  document.cookie = 'laoji_mock_refresh=; Path=/; Max-Age=0';
  navigation.length = 0;
  posts.length = 0;
  _resetTrack();
  replace.mockClear();
  push.mockClear();
  nav.path = '/login';
  server.events.on('request:start', async ({ request }) => {
    if (request.method !== 'POST') return;
    const path = new URL(request.url).pathname;
    if (!/\/auth\/(?:otp|verify)$/.test(path) && !path.endsWith('/me/onboarding')) return;
    posts.push({ path, body: (await request.clone().json()) as Json });
  });
});

afterEach(() => {
  restoreCookie?.();
  cleanup();
  _resetTrack();
  server.events.removeAllListeners();
  vi.restoreAllMocks();
});

describe('登录引导主流程', () => {
  it('AC-01-3 AC-01-7 AC-03-1 新用户勾选协议后发码进入 60 秒倒计时，验证通过记协议版本并进入引导，只选数据仓库后 P04 有该空间、7 个分类和读书空间', async () => {
    emptyLibrary();
    await loginWithCode('new@example.com');
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/onboarding'));
    await waitFor(() => expect(bodies('/auth/verify')).toHaveLength(1));
    expect(bodies('/auth/otp').map((b) => b.agreed_terms_version)).toEqual([TERMS_VERSION]);
    expect(bodies('/auth/verify').map((b) => b.agreed_terms_version)).toEqual([TERMS_VERSION]);
    expect(getAccessToken()).toBe('mock-access');
    expect(localStorage.getItem('laoji:mock:auth')).toBeNull();
    expect(localStorage.getItem('laoji:mock:refresh')).toBeNull();
    expect(await getMe()).toMatchObject({
      email: 'new@example.com',
      onboarded: false,
      target_roles: [],
    });
    expect(document.querySelector('[data-page="P03"]')).toBeNull();

    cleanup();
    nav.path = '/onboarding';
    renderWithProviders(<OnboardingScreen />);
    expect(document.querySelector('[data-page="P03"]')).not.toBeNull();
    const card = screen.getByRole('checkbox', { name: /数据仓库/ });
    fireEvent.click(card);
    expect(card.getAttribute('aria-checked')).toBe('true');
    await act(async () => {
      fireEvent.click(screen.getByTestId('onboarding-confirm'));
    });
    await waitFor(() => expect(bodies('/me/onboarding')).toEqual([{ roles: ['dw'] }]));
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/knowledge'));
    expect(await getMe()).toMatchObject({ onboarded: true, target_roles: ['dw'] });

    cleanup();
    renderKnowledge();
    expect(await screen.findByTestId('space-nav')).toBeTruthy();
    const spaces = await screen.findAllByTestId('space-item');
    expect(spaces.map((s) => s.textContent)).toEqual([
      expect.stringContaining('数据仓库'),
      expect.stringContaining('读书'),
    ]);
    expect(spaces[0]?.textContent).toContain('岗位空间');
    expect(spaces[1]?.textContent).toContain('系统空间');
    const cats = await screen.findAllByTestId('category-item');
    expect(cats.map((c) => c.querySelector('span.break-words')?.textContent)).toEqual(
      DW_CATEGORIES,
    );
    expect(document.querySelector('[data-page="P04"]')).not.toBeNull();
    expect(screen.queryByTestId('entry-card')).toBeNull();
    const dw = mockKnowledge.state.spaces.find((s) => s.role_key === 'dw');
    const reading = mockKnowledge.state.spaces.find((s) => s.type === 'reading');
    expect(mockKnowledge.state.categories.filter((c) => c.space_id === dw?.id)).toHaveLength(7);
    expect(mockKnowledge.state.categories.filter((c) => c.space_id === reading?.id)).toEqual([]);
    expect(navigation).toEqual(['/onboarding', '/knowledge']);
    expect(push).not.toHaveBeenCalled();
  });

  it('AC-03-2 跳过只留下读书空间，P04 显示空态，再次登录不再进入引导', async () => {
    emptyLibrary();
    await loginWithCode('new@example.com');
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/onboarding'));

    cleanup();
    nav.path = '/onboarding';
    renderWithProviders(<OnboardingScreen />);
    fireEvent.click(screen.getByTestId('onboarding-skip'));
    await waitFor(() => expect(bodies('/me/onboarding')).toEqual([{ roles: [] }]));
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/knowledge'));
    expect(await getMe()).toMatchObject({ onboarded: true, target_roles: [] });

    cleanup();
    renderKnowledge();
    expect(await screen.findByText('当前分类还没有条目')).toBeTruthy();
    const page = document.querySelector('[data-page="P04"]');
    expect(page).not.toBeNull();
    expect(page?.querySelector('[data-cell="S5"]')).not.toBeNull();
    expect(screen.queryByTestId('entry-card')).toBeNull();
    expect(screen.queryByText('还没有空间，先建一个吧')).toBeNull();
    const items = screen.getAllByTestId('space-item');
    expect(items).toHaveLength(1);
    expect(items[0]?.textContent).toContain('读书');
    expect(items[0]?.textContent).toContain('系统空间');
    expect(screen.queryByTestId('category-item')).toBeNull();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('读书');
    expect(mockKnowledge.state.spaces.map((s) => s.type)).toEqual(['reading']);
    expect(mockKnowledge.state.categories).toEqual([]);

    cleanup();
    await logout();
    mockAuth.setClock(() => Date.now() + 120_000);
    replace.mockClear();
    const mark = navigation.length;
    nav.path = '/login';
    await loginWithCode('new@example.com');
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/knowledge'));
    expect(replace).not.toHaveBeenCalledWith('/onboarding');
    expect(navigation.slice(mark)).toEqual(['/knowledge']);
    expect(screen.queryByTestId('onboarding-skip')).toBeNull();

    cleanup();
    replace.mockClear();
    nav.path = '/onboarding';
    renderWithProviders(
      <RouteGuard>
        <OnboardingScreen />
      </RouteGuard>,
    );
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/knowledge'));
    expect(screen.queryByTestId('onboarding-skip')).toBeNull();
    expect(screen.queryByRole('heading', { name: '嗨，先选一下你的目标岗位' })).toBeNull();
  });

  it('AC-01-8 老用户验证通过直接进入 P04，30 天内再打开免登录', async () => {
    const writes = spyRefreshCookie();
    await loginWithCode('old@example.com');
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/knowledge'));
    expect(replace).not.toHaveBeenCalledWith('/onboarding');
    expect(await getMe()).toMatchObject({
      email: 'old@example.com',
      onboarded: true,
      target_roles: ['dw'],
    });
    expect(localStorage.getItem('laoji:mock:auth')).toBeNull();
    expect(localStorage.getItem('laoji:mock:refresh')).toBeNull();
    expect(
      writes.some((w) => w.includes('laoji_mock_refresh=') && w.includes(`Max-Age=${THIRTY_DAYS}`)),
    ).toBe(true);

    cleanup();
    renderKnowledge();
    expect(await screen.findByTestId('space-item')).toBeTruthy();
    expect(document.querySelector('[data-page="P04"]')).not.toBeNull();
    expect(screen.getByTestId('space-nav')).toBeTruthy();
    expect(navigation).toEqual(['/knowledge']);

    cleanup();
    mockAuth.reset();
    setAccessToken(null);
    document.cookie = `laoji_mock_refresh=${encodeURIComponent('old@example.com')}; Path=/; Max-Age=${THIRTY_DAYS}; SameSite=Lax`;
    replace.mockClear();
    nav.path = '/knowledge';
    renderWithProviders(
      <RouteGuard>
        <KnowledgeShell>
          <EntryList />
        </KnowledgeShell>
      </RouteGuard>,
    );
    expect(await screen.findByTestId('space-item')).toBeTruthy();
    expect(document.querySelector('[data-page="P04"]')).not.toBeNull();
    expect(screen.getByTestId('space-nav')).toBeTruthy();
    expect(screen.queryByTestId('email-login')).toBeNull();
    expect(replace).not.toHaveBeenCalledWith('/login');
    expect(replace).not.toHaveBeenCalledWith('/onboarding');
    expect(getAccessToken()).toBe('mock-access');
  });
});
