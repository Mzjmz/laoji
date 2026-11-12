// @vitest-environment jsdom
/**
 * T57-01：409 STATE_CONFLICT 时 toast 附录 F common.error。
 * UX90-02a：同一冲突后输入框保持发送时清掉的空，原文不写回。
 */
import { useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { http } from 'msw';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { useToast } from '@/components/ui/Toast';
import { COPY } from '@/lib/generated/error-map';
import { registerErrorSink } from '@/lib/errors';
import { err } from '@/mocks/utils';
import { server } from '@/mocks/node';
import { nav } from '../chat-nav';
import { renderWithProviders } from './render-with-providers';

vi.mock('next/navigation', async () => {
  const m = await import('../chat-nav');
  return {
    useSearchParams: () => m.useNavSearch(),
    usePathname: () => m.nav.pathname,
    useRouter: () => ({ push: m.nav.push, replace: m.nav.replace, prefetch: () => undefined }),
  };
});

import { ChatShell } from '@/app/chat/_components/ChatShell';
import { ChatThread } from '@/app/chat/_components/ChatThread';

const TYPED = '这句在冲突后不写回输入框';

function BindSink() {
  const toast = useToast();
  useEffect(() => {
    registerErrorSink({ toast, toLogin: () => undefined });
  }, [toast]);
  return null;
}

function renderChat() {
  nav.pathname = '/chat';
  nav.reset();
  return renderWithProviders(
    <>
      <BindSink />
      <ChatShell>
        <ChatThread />
      </ChatShell>
    </>,
  );
}

function armConflict() {
  server.use(
    http.post('*/api/v1/conversations/:conversationId/messages', () =>
      err(409, 'STATE_CONFLICT', { reason: 'not_interrupted' }),
    ),
  );
}

async function sendTyped() {
  renderChat();
  await screen.findByText('想聊点什么？');
  armConflict();
  fireEvent.change(screen.getByTestId('composer'), { target: { value: TYPED } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
}

afterEach(() => {
  registerErrorSink({ toast: () => undefined, toLogin: () => undefined });
  cleanup();
});

describe('对话发送 409', () => {
  it('409 STATE_CONFLICT toast 附录 F common.error', async () => {
    await sendTyped();
    await waitFor(() => {
      const toast = document.querySelector('[role="status"][data-copy-key="common.error"]');
      expect(toast?.textContent).toBe(COPY['common.error']);
    });
  });

  it('409 STATE_CONFLICT 后输入框仍是空的', async () => {
    await sendTyped();
    await waitFor(() => {
      expect(document.querySelector('[role="status"][data-copy-key="common.error"]')).toBeTruthy();
    });
    expect((screen.getByTestId('composer') as HTMLTextAreaElement).value).toBe('');
  });
});
