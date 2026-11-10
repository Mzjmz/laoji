// @vitest-environment jsdom
/** FX89-02：新建读书会话的断网 / TypeError 显示 common.error，对话框和已填内容留着。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { err } from '@/mocks/utils';
import { mockChat } from '@/mocks/fe-b-chat';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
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

const BOOK = '深度工作';
const AUTHOR = '纽波特';
const NOTES = '边界还在';

beforeEach(() => {
  nav.pathname = '/reading';
  nav.reset();
  nav.push.mockClear();
  nav.replace.mockClear();
  mockChat.reset();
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

async function openNew() {
  renderWithProviders(<ReadingScreen />);
  const s32 = (
    await screen.findByText('还没有读书会话，新建一个开始读书吧', {
      selector: '[data-cell="S32"] [data-copy-key="reading.empty"]',
    })
  ).closest('[data-cell="S32"]') as HTMLElement;
  fireEvent.click(within(s32).getByRole('button', { name: '新建读书会话' }));
  return screen.findByRole('dialog', { name: '新建读书会话' });
}

function fill(dlg: HTMLElement) {
  fireEvent.change(within(dlg).getByRole('textbox', { name: '书名' }), {
    target: { value: BOOK },
  });
  fireEvent.change(within(dlg).getByRole('textbox', { name: '作者' }), {
    target: { value: AUTHOR },
  });
  fireEvent.change(within(dlg).getByRole('textbox', { name: '笔记' }), {
    target: { value: NOTES },
  });
}

function expectKept(dlg: HTMLElement) {
  expect(screen.getByRole('dialog', { name: '新建读书会话' })).toBe(dlg);
  expect((within(dlg).getByRole('textbox', { name: '书名' }) as HTMLInputElement).value).toBe(BOOK);
  expect((within(dlg).getByRole('textbox', { name: '作者' }) as HTMLInputElement).value).toBe(
    AUTHOR,
  );
  expect((within(dlg).getByRole('textbox', { name: '笔记' }) as HTMLInputElement).value).toBe(
    NOTES,
  );
  expect((within(dlg).getByRole('button', { name: '创建' }) as HTMLButtonElement).disabled).toBe(
    false,
  );
  expect(mockChat.state.convs).toHaveLength(0);
  expect(nav.replace).not.toHaveBeenCalled();
}

describe('FX89-02 新建读书会话失败', () => {
  it('HttpResponse.error 与 TypeError 显示 common.error，对话框留着，创建可再点', async () => {
    const cases: Array<{ name: string; fail: () => void }> = [
      {
        name: 'HttpResponse.error',
        fail: () => {
          server.use(
            http.post('*/api/v1/conversations', () => HttpResponse.error(), { once: true }),
          );
        },
      },
      {
        name: 'TypeError',
        fail: () => {
          vi.spyOn(globalThis, 'fetch').mockImplementationOnce(() =>
            Promise.reject(new TypeError('offline')),
          );
        },
      },
    ];
    for (const item of cases) {
      cleanup();
      server.resetHandlers();
      mockChat.reset();
      nav.reset();
      nav.replace.mockClear();
      const trap = trackRejections();
      try {
        const dlg = await openNew();
        fill(dlg);
        item.fail();
        fireEvent.click(within(dlg).getByRole('button', { name: '创建' }));
        const alert = await within(dlg).findByRole('alert');
        expect(alert.getAttribute('data-copy-key'), item.name).toBe('common.error');
        expect(alert.textContent, item.name).toBe(t('common.error'));
        expectKept(dlg);
        fireEvent.click(within(dlg).getByRole('button', { name: '创建' }));
        expect(await screen.findByRole('heading', { level: 1, name: `《${BOOK}》` })).toBeTruthy();
        expect(screen.queryByRole('dialog', { name: '新建读书会话' })).toBeNull();
        expect(mockChat.state.convs).toHaveLength(1);
        expect(nav.replace).toHaveBeenCalledWith(expect.stringMatching(/^\/reading\?c=/));
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(trap.reasons, item.name).toEqual([]);
      } finally {
        trap.stop();
        vi.restoreAllMocks();
      }
    }
  });

  it('上传附件遇到 HttpResponse.error 显示 common.error，书名、笔记和附件还在，创建可再点', async () => {
    let uploads = 0;
    server.use(
      http.post('*/api/v1/files', () => {
        uploads += 1;
        if (uploads === 1) return HttpResponse.error();
        const id = '00000000-0000-4000-8000-00000000f001';
        mockChat.putFile(id, { parse_status: 'done' });
        return HttpResponse.json({ id, status: 'ready' }, { status: 201 });
      }),
    );
    const trap = trackRejections();
    try {
      const dlg = await openNew();
      fill(dlg);
      const file = new File(['# 摘录'], 'note.md', { type: 'text/markdown' });
      fireEvent.change(within(dlg).getByLabelText('笔记文件'), { target: { files: [file] } });
      fireEvent.click(within(dlg).getByRole('button', { name: '创建' }));
      const alert = await within(dlg).findByRole('alert');
      expect(alert.getAttribute('data-copy-key')).toBe('common.error');
      expect(alert.textContent).toBe(t('common.error'));
      expectKept(dlg);
      expect(uploads).toBe(1);
      const input = within(dlg).getByLabelText('笔记文件') as HTMLInputElement;
      expect(input.files?.[0]?.name).toBe('note.md');
      fireEvent.click(within(dlg).getByRole('button', { name: '创建' }));
      expect(await screen.findByRole('heading', { level: 1, name: `《${BOOK}》` })).toBeTruthy();
      await waitFor(() => expect(uploads).toBe(2));
      expect(mockChat.state.convs).toHaveLength(1);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(trap.reasons).toEqual([]);
    } finally {
      trap.stop();
    }
  });

  it('ApiError 仍走 ErrorText，对话框和书名留着', async () => {
    server.use(
      http.post('*/api/v1/conversations', () =>
        err(400, 'VALIDATION_ERROR', { field: 'book_title', reason: 'max_length' }),
      ),
    );
    const dlg = await openNew();
    fill(dlg);
    fireEvent.click(within(dlg).getByRole('button', { name: '创建' }));
    const alert = await within(dlg).findByRole('alert');
    expect(alert.getAttribute('data-copy-key')).toBe('conversation.book_title_too_long');
    expect(alert.textContent).toBe(t('conversation.book_title_too_long'));
    expect(within(dlg).queryByText(t('common.error'))).toBeNull();
    expectKept(dlg);
    expect((within(dlg).getByRole('button', { name: '创建' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });
});
