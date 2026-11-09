// @vitest-environment jsdom
/** T87-02：确认时带上 space_id / category_id；400、502、TypeError 有文案，没有未处理拒绝。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { err } from '@/mocks/utils';
import { mockKnowledge } from '@/mocks/fe-b-knowledge';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { createConversation } from '@/lib/chat/api';
import { t } from '@/lib/i18n';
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

import { ReadingScreen } from '@/app/reading/_components/ReadingScreen';

const BOOK = '边界札记';
type ConfirmBody = { items?: { space_id?: string; category_id?: string }[] };

beforeEach(() => {
  nav.pathname = '/reading';
  nav.reset();
});
afterEach(() => cleanup());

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

async function openBook() {
  const c = await createConversation({ type: 'reading', book_title: BOOK });
  nav.reset(`c=${c.id}`);
  renderWithProviders(<ReadingScreen />);
  await screen.findByRole('heading', { level: 1, name: `《${BOOK}》` });
}

async function openDeposit() {
  await openBook();
  fireEvent.click(screen.getByRole('button', { name: '存入知识库' }));
  return screen.findByRole('dialog', { name: '存入知识库' });
}

const readingEntries = () =>
  mockKnowledge.state.entries.filter((e) => e.source_type === 'reading' && !e.deleted);

describe('读书存入知识库的目标和错误', () => {
  it('确认条目带上 space_id 和 category_id，toast 是 reading.kb_saved，再存不重复分类', async () => {
    const trap = trackRejections();
    const used = mockKnowledge.state.organizeUsed;
    const bodies: ConfirmBody[] = [];
    server.use(
      http.post('*/api/v1/organize/:taskId/confirm', async ({ request }) => {
        bodies.push((await request.clone().json()) as ConfirmBody);
        return undefined;
      }),
    );
    try {
      const dlg = await openDeposit();
      fireEvent.click(within(dlg).getByRole('button', { name: '确认' }));
      const toast = await screen.findByRole('status');
      expect(toast.getAttribute('data-copy-key')).toBe('reading.kb_saved');
      expect(toast.textContent).toBe(t('reading.kb_saved', { 书名: BOOK, n: 3 }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      const cat = mockKnowledge.state.categories.find((c) => c.name === BOOK);
      expect(cat?.id).toBeTruthy();
      expect(bodies[0]?.items).toHaveLength(3);
      expect(bodies[0]?.items?.every((it) => it.space_id && it.category_id === cat?.id)).toBe(true);
      expect(mockKnowledge.state.categories.filter((c) => c.name === BOOK)).toHaveLength(1);
      expect(readingEntries()).toHaveLength(3);
      expect(mockKnowledge.state.organizeUsed).toBe(used + 1);
      fireEvent.click(screen.getByRole('button', { name: '存入知识库' }));
      const again = await screen.findByRole('dialog', { name: '存入知识库' });
      expect(again.querySelector('[data-copy-key="reading.kb_dup"]')?.textContent).toBe(
        t('reading.kb_dup', { n: 3 }),
      );
      fireEvent.click(within(again).getByRole('button', { name: '确认' }));
      await waitFor(() => expect(readingEntries()).toHaveLength(6));
      expect(mockKnowledge.state.categories.filter((c) => c.name === BOOK)).toHaveLength(1);
      expect(bodies[1]?.items?.every((it) => it.category_id === cat?.id)).toBe(true);
      expect(trap.reasons).toEqual([]);
    } finally {
      trap.stop();
    }
  });

  it('确认的 400、502 和 TypeError 显示文案，对话框留着，没有未处理拒绝', async () => {
    const cases = [
      {
        name: '400',
        response: () =>
          err(400, 'VALIDATION_ERROR', { field: 'items[0].category_id', reason: 'required' }),
        key: 'common.error' as const,
      },
      {
        name: '502',
        response: () => err(502, 'AI_UPSTREAM_ERROR'),
        key: 'ai.failed' as const,
      },
      { name: 'TypeError', response: () => HttpResponse.error(), key: 'common.error' as const },
    ];
    for (const item of cases) {
      cleanup();
      server.resetHandlers();
      mockKnowledge.reset();
      nav.reset();
      const trap = trackRejections();
      try {
        const dlg = await openDeposit();
        server.use(http.post('*/api/v1/organize/:taskId/confirm', () => item.response()));
        fireEvent.click(within(dlg).getByRole('button', { name: '确认' }));
        const alert = await within(dlg).findByRole('alert');
        expect(alert.getAttribute('data-copy-key'), item.name).toBe(item.key);
        expect(alert.textContent).toBe(t(item.key));
        expect(screen.getByRole('dialog', { name: '存入知识库' })).toBeTruthy();
        expect(readingEntries()).toHaveLength(0);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(trap.reasons, item.name).toEqual([]);
      } finally {
        trap.stop();
      }
    }
  });

  it('整理请求失败显示文案，不打开对话框，没有未处理拒绝', async () => {
    const trap = trackRejections();
    try {
      await openBook();
      server.use(http.post('*/api/v1/organize', () => HttpResponse.error()));
      fireEvent.click(screen.getByRole('button', { name: '存入知识库' }));
      const alert = await screen.findByRole('alert');
      expect(alert.getAttribute('data-copy-key')).toBe('common.error');
      expect(alert.textContent).toBe(t('common.error'));
      expect(screen.queryByRole('dialog', { name: '存入知识库' })).toBeNull();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(trap.reasons).toEqual([]);
    } finally {
      trap.stop();
    }
  });
});
