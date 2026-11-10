// @vitest-environment jsdom
/** FX90-02：问老己创建/更新会话和存为条目整理失败要看见文案，不能变成未处理拒绝。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { QA_DAILY_LIMIT } from '@/lib/chat/api';
import { COPY } from '@/lib/generated/error-map';
import { t } from '@/lib/i18n';
import { chatHandlers, mockChat } from '@/mocks/fe-b-chat';
import { err } from '@/mocks/handlers';
import { server } from '@/mocks/node';
import { nav } from '../chat-nav';
import { renderWithProviders } from './render-with-providers';

/** FE-A 的固定 /quota 排在前面；额度用例改用 FE-B 有状态 /quota。 */
const useChatQuota = () =>
  server.use(
    ...chatHandlers.filter(
      (h) => h.info.method === 'GET' && String(h.info.path).endsWith('/quota'),
    ),
  );

vi.mock('next/navigation', async () => {
  const m = await import('../chat-nav');
  return {
    useSearchParams: () => m.useNavSearch(),
    usePathname: () => m.nav.pathname,
    useRouter: () => ({ push: m.nav.push, replace: m.nav.replace, prefetch: () => undefined }),
  };
});

import { AskPanel } from '@/app/knowledge/_components/AskPanel';

const assistants = () => [...document.querySelectorAll('article[data-role="assistant"]')];
const composer = () => screen.getByTestId('composer') as HTMLTextAreaElement;

function trackRejections() {
  const reasons: unknown[] = [];
  const onWindow = (event: PromiseRejectionEvent) => {
    event.preventDefault();
    reasons.push(event.reason);
  };
  window.addEventListener('unhandledrejection', onWindow);
  return {
    reasons,
    stop() {
      window.removeEventListener('unhandledrejection', onWindow);
    },
  };
}

async function openPanel() {
  renderWithProviders(<AskPanel />);
  await screen.findByRole('heading', { name: '问老己' });
}

function typeDraft(text: string) {
  fireEvent.change(composer(), { target: { value: text } });
}

async function send(text: string) {
  const before = assistants().length;
  typeDraft(text);
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  await waitFor(() => expect(assistants().length).toBe(before + 1));
}

beforeEach(() => {
  nav.pathname = '/knowledge';
  nav.reset();
});
afterEach(() => cleanup());

describe('FX90-02 问老己失败可见', () => {
  it('首次提问 POST /conversations 抛 TypeError 或返回 500：显示 common.error，输入还在，没有未处理拒绝', async () => {
    const cases: Array<{ name: string; arm: () => void }> = [
      {
        name: 'TypeError',
        arm: () => {
          vi.spyOn(globalThis, 'fetch').mockImplementationOnce(() =>
            Promise.reject(new TypeError('offline')),
          );
        },
      },
      {
        name: '500',
        arm: () => {
          server.use(
            http.post('*/api/v1/conversations', () => err(500, 'INTERNAL_ERROR'), { once: true }),
          );
        },
      },
    ];
    for (const item of cases) {
      cleanup();
      server.resetHandlers();
      mockChat.reset();
      nav.reset();
      const trap = trackRejections();
      try {
        await openPanel();
        const draft = `还没发出去 ${item.name}`;
        typeDraft(draft);
        item.arm();
        fireEvent.click(screen.getByRole('button', { name: '发送' }));
        const alert = await screen.findByRole('alert');
        expect(alert.getAttribute('data-copy-key'), item.name).toBe('common.error');
        expect(alert.textContent, item.name).toBe(COPY['common.error']);
        expect(composer().value, item.name).toBe(draft);
        expect(
          screen.getByRole('button', { name: '发送' }).hasAttribute('disabled'),
          item.name,
        ).toBe(false);
        expect(assistants(), item.name).toHaveLength(0);
        expect(mockChat.state.convs, item.name).toHaveLength(0);
        expect(screen.queryByRole('dialog'), item.name).toBeNull();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(trap.reasons, item.name).toEqual([]);
        fireEvent.click(screen.getByRole('button', { name: '发送' }));
        await waitFor(() => expect(assistants()).toHaveLength(1));
        expect(composer().value, item.name).toBe('');
        expect(screen.queryByRole('alert'), item.name).toBeNull();
      } finally {
        trap.stop();
        vi.restoreAllMocks();
      }
    }
  });

  it('已有会话时更新范围失败：显示 common.error，不发送，输入还在', async () => {
    const trap = trackRejections();
    try {
      await openPanel();
      await send('先问当前空间');
      const before = mockChat.state.convs[0]?.space_scope;
      typeDraft('改范围后再问');
      fireEvent.change(screen.getByRole('combobox', { name: '范围' }), {
        target: { value: 'all' },
      });
      server.use(
        http.patch('*/api/v1/conversations/:conversationId', () => err(500, 'INTERNAL_ERROR'), {
          once: true,
        }),
      );
      fireEvent.click(screen.getByRole('button', { name: '发送' }));
      const alert = await screen.findByRole('alert');
      expect(alert.getAttribute('data-copy-key')).toBe('common.error');
      expect(alert.textContent).toBe(COPY['common.error']);
      expect(composer().value).toBe('改范围后再问');
      expect(assistants()).toHaveLength(1);
      expect(mockChat.state.convs[0]?.space_scope).toEqual(before);
      expect(screen.getByRole('button', { name: '发送' }).hasAttribute('disabled')).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(trap.reasons).toEqual([]);
      fireEvent.click(screen.getByRole('button', { name: '发送' }));
      await waitFor(() => expect(assistants()).toHaveLength(2));
      expect(mockChat.state.convs[0]?.space_scope).toEqual({ mode: 'all' });
      expect(composer().value).toBe('');
    } finally {
      trap.stop();
    }
  });

  it('存为条目时整理失败：不打开确认框，显示 common.error，回答还在', async () => {
    const cases: Array<{ name: string; arm: () => void }> = [
      {
        name: 'TypeError',
        arm: () => {
          server.use(http.post('*/api/v1/organize', () => HttpResponse.error(), { once: true }));
        },
      },
      {
        name: '500',
        arm: () => {
          server.use(
            http.post('*/api/v1/organize', () => err(500, 'INTERNAL_ERROR'), { once: true }),
          );
        },
      },
    ];
    for (const item of cases) {
      cleanup();
      server.resetHandlers();
      mockChat.reset();
      nav.reset();
      const trap = trackRejections();
      try {
        await openPanel();
        await send(`这条回答还在 ${item.name}`);
        item.arm();
        fireEvent.click(screen.getByRole('button', { name: '存为条目' }));
        const alert = await screen.findByRole('alert');
        expect(alert.getAttribute('data-copy-key'), item.name).toBe('common.error');
        expect(alert.textContent, item.name).toBe(COPY['common.error']);
        expect(screen.queryByRole('dialog'), item.name).toBeNull();
        expect(assistants(), item.name).toHaveLength(1);
        expect(screen.getByRole('button', { name: '存为条目' })).toBeTruthy();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(trap.reasons, item.name).toEqual([]);
        fireEvent.click(screen.getByRole('button', { name: '存为条目' }));
        expect(await screen.findByRole('dialog', { name: '存为条目' })).toBeTruthy();
        expect(assistants(), item.name).toHaveLength(1);
      } finally {
        trap.stop();
      }
    }
  });

  it('额度用尽后再发只出现一处 quota.exhausted，没有相同 toast', async () => {
    useChatQuota();
    await openPanel();
    await waitFor(() => expect(composer().disabled).toBe(false));
    mockChat.state.qaUsed = QA_DAILY_LIMIT;
    typeDraft('额度用尽后再发');
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    const alert = await screen.findByRole('alert');
    expect(alert.getAttribute('data-copy-key')).toBe('quota.exhausted');
    expect(alert.textContent).toBe(t('quota.exhausted', { 功能: '问答' }));
    expect(document.querySelectorAll('[data-copy-key="quota.exhausted"]')).toHaveLength(1);
    expect(document.querySelector('[role="status"][data-copy-key="quota.exhausted"]')).toBeNull();
    expect(document.querySelectorAll('[role="alert"]')).toHaveLength(1);
    await waitFor(() => expect(composer().disabled).toBe(true));
  });
});
