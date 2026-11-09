// @vitest-environment jsdom
/**
 * T86-01：生成大纲进行中显示 ppt.outline_generating，按钮禁用且 aria-busy。
 * 再点不发第二次请求。TypeError 与空大纲显示 common.error。
 * 429 QUOTA_EXCEEDED 仍是 quota.exhausted。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { delay, http, HttpResponse } from 'msw';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { PptPanel } from '@/components/ppt/PptPanel';
import { createConversation } from '@/lib/chat/api';
import { t } from '@/lib/i18n';
import { server } from '@/mocks/node';
import { mockPpt, pptHandlers } from '@/mocks/ppt-handlers';
import { err, MOCK_BASE } from '@/mocks/utils';
import { renderWithProviders } from './render-with-providers';

const OUTLINE = `${MOCK_BASE}/ppt/projects/:projectId/outline`;

beforeEach(() => {
  sessionStorage.clear();
  mockPpt.reset();
  server.use(...pptHandlers);
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  mockPpt.reset();
});

async function openScope() {
  const created = await createConversation({ type: 'reading', book_title: '虚构书稿' });
  renderWithProviders(<PptPanel conversationId={created.id ?? ''} bookTitle="虚构书稿" />);
  const root = await screen.findByTestId('ppt-panel');
  await waitFor(() => expect(root.getAttribute('data-project')).toBeTruthy());
  fireEvent.click(within(root).getByRole('button', { name: '第1章' }));
  fireEvent.click(within(root).getByRole('button', { name: '确认范围' }));
  return root;
}

function nextButton(root: HTMLElement): HTMLButtonElement {
  return within(root).getByRole('button', { name: '下一步：生成大纲' }) as HTMLButtonElement;
}

describe('PPT 生成大纲反馈', () => {
  it('挂起 generateOutline 时显示进行中文案，按钮禁用，再点不发第二次请求', async () => {
    let posts = 0;
    server.use(
      http.post(OUTLINE, async () => {
        posts += 1;
        await delay('infinite');
        return HttpResponse.json({});
      }),
    );
    const root = await openScope();
    fireEvent.click(nextButton(root));
    const note = await screen.findByText(t('ppt.outline_generating'));
    expect(note.getAttribute('data-copy-key')).toBe('ppt.outline_generating');
    const button = nextButton(root);
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(button);
    await waitFor(() => expect(posts).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(posts).toBe(1);
  });

  it('generateOutline 拒绝 TypeError 时显示 common.error', async () => {
    server.use(http.post(OUTLINE, () => HttpResponse.error()));
    const root = await openScope();
    fireEvent.click(nextButton(root));
    const toast = await screen.findByRole('status');
    expect(toast.getAttribute('data-copy-key')).toBe('common.error');
    expect(toast.textContent).toBe(t('common.error'));
    const alert = screen.getByRole('alert');
    expect(alert.getAttribute('data-copy-key')).toBe('common.error');
    expect(alert.textContent).toBe(t('common.error'));
    expect(nextButton(root).disabled).toBe(false);
  });

  it('generateOutline 返回空对象时显示 common.error', async () => {
    server.use(http.post(OUTLINE, () => HttpResponse.json({})));
    const root = await openScope();
    fireEvent.click(nextButton(root));
    const alert = await screen.findByRole('alert');
    expect(alert.getAttribute('data-copy-key')).toBe('common.error');
    expect(alert.textContent).toBe(t('common.error'));
    expect(screen.getByRole('status').getAttribute('data-copy-key')).toBe('common.error');
    expect(screen.queryByText(t('ppt.outline_generating'))).toBeNull();
  });

  it('ApiError 429 QUOTA_EXCEEDED 仍显示 quota.exhausted', async () => {
    server.use(
      http.post(OUTLINE, () =>
        err(429, 'QUOTA_EXCEEDED', { key: 'qa_daily', limit: 50, remaining: 0 }),
      ),
    );
    const root = await openScope();
    fireEvent.click(nextButton(root));
    const alert = await screen.findByRole('alert');
    expect(alert.getAttribute('data-copy-key')).toBe('quota.exhausted');
    expect(alert.textContent).toBe(t('quota.exhausted'));
    expect(document.querySelector('[data-copy-key="common.error"]')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });
});
