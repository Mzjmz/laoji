// @vitest-environment jsdom
/** 额度横幅：用尽且没有 QUOTA_EXCEEDED 气泡时显示；气泡已经是这句时不再加一条。 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { http } from 'msw';
import { createConversation } from '@/lib/chat/api';
import { chatHandlers, mockChat } from '@/mocks/fe-b-chat';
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

import { AskPanel } from '@/app/knowledge/_components/AskPanel';
import { ReadingScreen } from '@/app/reading/_components/ReadingScreen';

const banners = () => document.querySelectorAll('[data-copy-key="quota.exhausted"]');
const useChatQuota = () =>
  server.use(
    ...chatHandlers.filter((h) => h.info.method === 'GET' && String(h.info.path).endsWith('/quota')),
  );
const arm429 = () =>
  server.use(
    http.post('*/api/v1/conversations/:conversationId/messages', () => {
      mockChat.state.qaUsed = 50;
      return err(429, 'QUOTA_EXCEEDED', { key: 'qa_daily', limit: 50, remaining: 0 });
    }),
  );

async function expectOneAfterSend() {
  fireEvent.change(screen.getByTestId('composer'), { target: { value: '再来一次' } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  await waitFor(() => {
    expect((screen.getByTestId('composer') as HTMLTextAreaElement).disabled).toBe(true);
    expect(banners()).toHaveLength(1);
  });
}

afterEach(() => {
  cleanup();
  mockChat.reset();
  nav.reset();
});

describe('额度横幅条件', () => {
  it('AskPanel 只是用尽时有横幅，429 之后仍然只有一处', async () => {
    useChatQuota();
    mockChat.state.qaUsed = 50;
    renderWithProviders(<AskPanel />);
    await waitFor(() => expect(banners()).toHaveLength(1));
    cleanup();
    mockChat.state.qaUsed = 0;
    useChatQuota();
    arm429();
    renderWithProviders(<AskPanel />);
    await screen.findByRole('heading', { name: '问老己' });
    await expectOneAfterSend();
  });

  it('ReadingScreen 只是用尽时有横幅，429 之后仍然只有一处', async () => {
    useChatQuota();
    mockChat.state.qaUsed = 50;
    nav.pathname = '/reading';
    const first = await createConversation({ type: 'reading', book_title: '横幅书' });
    nav.reset(`c=${first.id}`);
    renderWithProviders(<ReadingScreen />);
    await screen.findByRole('heading', { level: 1, name: '《横幅书》' });
    await waitFor(() => expect(banners()).toHaveLength(1));
    cleanup();
    mockChat.reset();
    useChatQuota();
    arm429();
    const again = await createConversation({ type: 'reading', book_title: '横幅书' });
    nav.pathname = '/reading';
    nav.reset(`c=${again.id}`);
    renderWithProviders(<ReadingScreen />);
    await screen.findByRole('heading', { level: 1, name: '《横幅书》' });
    await expectOneAfterSend();
  });
});
