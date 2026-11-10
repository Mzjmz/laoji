// @vitest-environment jsdom
/**
 * AC-15-2 / F15。设置页退出登录：POST /auth/logout，清本地草稿前缀和内存会话，再去 /login。
 * 接口失败同样清本地。注销区仍然没有自助按钮。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { getAccessToken, setAccessToken } from '@/lib/api/session';
import { renderWithProviders } from './render-with-providers';

const replace = vi.fn();
const push = vi.fn();
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/settings',
  useParams: () => ({}),
  useRouter: () => ({
    push,
    replace,
    refresh: vi.fn(),
    prefetch: () => undefined,
  }),
}));

import SettingsPage from '@/app/settings/page';

const ME = {
  id: 'u1',
  email: 'demo@example.com',
  nickname: '老己',
  onboarded: true,
};

function seedLocal() {
  localStorage.setItem('laoji:draft:u1:entry:e1', '{"title":"草稿"}');
  localStorage.setItem('laoji:draft-owner', 'u1');
  localStorage.setItem('laoji:pref:theme', 'keep');
  setAccessToken('access-1');
}

function renderPage() {
  return renderWithProviders(<SettingsPage />);
}

/** 第一下打开确认框，第二下在框里确认。取消不在这里点。 */
async function confirmLogout() {
  fireEvent.click(await screen.findByRole('button', { name: '退出登录' }));
  const dialog = await screen.findByRole('dialog', { name: '退出登录' });
  fireEvent.click(within(dialog).getByRole('button', { name: '退出登录' }));
}

function isSelfServiceDelete(el: HTMLElement): boolean {
  const blob = `${el.textContent ?? ''} ${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('data-testid') ?? ''}`;
  return /注销|删除账号|delete[-_ ]?account/i.test(blob);
}

beforeEach(() => {
  replace.mockReset();
  push.mockReset();
  localStorage.clear();
  sessionStorage.clear();
  setAccessToken(null);
  server.use(http.get('*/api/v1/me', () => HttpResponse.json(ME)));
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  setAccessToken(null);
  server.events.removeAllListeners();
});

describe('AC-15-2 F15 设置页退出登录', () => {
  it('AC-15-2 点击退出登录先 POST /auth/logout，再进入 /login，并清掉内存会话', async () => {
    const order: string[] = [];
    seedLocal();
    server.use(
      http.post('*/api/v1/auth/logout', () => {
        order.push('post');
        return new HttpResponse(null, { status: 204 });
      }),
    );
    replace.mockImplementation(() => {
      order.push('login');
    });
    renderPage();
    await confirmLogout();
    await waitFor(() => {
      expect(replace).toHaveBeenCalledWith('/login');
    });
    expect(order).toEqual(['post', 'login']);
    expect(push).not.toHaveBeenCalled();
    expect(getAccessToken()).toBeNull();
    expect(localStorage.getItem('laoji:draft:u1:entry:e1')).toBeNull();
    expect(localStorage.getItem('laoji:draft-owner')).toBeNull();
  });

  it('AC-15-2 退出登录失败仍清除本地草稿前缀和会话，并进入 /login', async () => {
    seedLocal();
    server.use(
      http.post('*/api/v1/auth/logout', () =>
        HttpResponse.json({ code: 'UNAUTHORIZED', message: 'UNAUTHORIZED' }, { status: 401 }),
      ),
    );
    renderPage();
    await confirmLogout();
    await waitFor(() => {
      expect(replace).toHaveBeenCalledWith('/login');
    });
    expect(getAccessToken()).toBeNull();
    expect(localStorage.getItem('laoji:draft:u1:entry:e1')).toBeNull();
    expect(localStorage.getItem('laoji:draft-owner')).toBeNull();
    expect(push).not.toHaveBeenCalled();
  });

  it('AC-15-2 注销区仍然没有自助按钮，退出登录在区外', async () => {
    const calls: string[] = [];
    server.events.on('request:start', ({ request }) => {
      calls.push(`${request.method} ${new URL(request.url).pathname}`);
    });
    renderPage();
    const logout = await screen.findByTestId('settings-logout');
    expect(logout.textContent).toBe('退出登录');
    const note = document.querySelector('[data-copy-key="profile.delete_by_email"]');
    expect(note).not.toBeNull();
    const scope = note!.closest('section') ?? note!.parentElement;
    expect(scope?.querySelector('button, [role="button"]')).toBeNull();
    expect(scope?.contains(logout)).toBe(false);
    expect(screen.queryAllByRole('button').filter(isSelfServiceDelete)).toEqual([]);
    expect(calls.filter((line) => line.startsWith('DELETE'))).toEqual([]);
    expect(calls.some((line) => /\/account\b|\/users\b|deactivate/i.test(line))).toBe(false);
  });

  it('AC-15-2 退出登录清掉草稿和导出任务，其他本地数据保留', async () => {
    seedLocal();
    localStorage.setItem('laoji:export-job:u1', 'job-1');
    renderPage();
    await confirmLogout();
    await waitFor(() => {
      expect(localStorage.getItem('laoji:draft:u1:entry:e1')).toBeNull();
    });
    expect(localStorage.getItem('laoji:draft-owner')).toBeNull();
    expect(localStorage.getItem('laoji:export-job:u1')).toBeNull();
    expect(localStorage.getItem('laoji:pref:theme')).toBe('keep');
    expect(getAccessToken()).toBeNull();
    expect(replace).toHaveBeenCalledWith('/login');
  });

  it('确认框打开时焦点在取消，Esc 关闭并回到退出登录，取消不发请求', async () => {
    renderPage();
    const trigger = await screen.findByRole('button', { name: '退出登录' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: '退出登录' });
    const cancel = within(dialog).getByRole('button', { name: '取消' });
    const confirm = within(dialog).getByRole('button', { name: '退出登录' });
    await waitFor(() => expect(document.activeElement).toBe(cancel));

    // jsdom 不执行 Tab 的默认移动。陷阱只在两端折返：Shift+Tab 从取消到确认，Tab 再回到取消。
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(confirm);
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(cancel);

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(trigger);
    expect(replace).not.toHaveBeenCalled();

    trigger.focus();
    fireEvent.click(trigger);
    const again = await screen.findByRole('dialog', { name: '退出登录' });
    fireEvent.click(within(again).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(replace).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);
  });
});
