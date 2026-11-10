// @vitest-environment jsdom
/**
 * T86-02：押题生成中文案；429 / 502 / TypeError 各走对照表；没有未处理的拒绝。
 */
import { useEffect, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { QuestionsView } from '@/components/prep/QuestionsView';
import { useToast } from '@/components/ui/Toast';
import * as prepApi from '@/lib/api/prep';
import { QUOTA_LABEL } from '@/lib/api/hooks';
import { ApiError, registerErrorSink } from '@/lib/errors';
import { t } from '@/lib/i18n';
import type { PrepCard } from '@/lib/prep/types';
import { mockPrep } from '@/mocks/fe-a-prep';
import { server } from '@/mocks/node';
import { renderWithProviders } from './render-with-providers';

const rejections: unknown[] = [];

function onRejection(reason: unknown) {
  rejections.push(reason);
}

function Sink() {
  const toast = useToast();
  useEffect(() => {
    registerErrorSink({ toast, toLogin: () => {} });
  }, [toast]);
  return null;
}

function card(over: Partial<PrepCard> = {}): PrepCard {
  return mockPrep.seed({
    title: '押题岗',
    questions_status: 'none',
    questions: [],
    ...over,
  });
}

function watchQuota() {
  const hits: string[] = [];
  const onStart = ({ request }: { request: Request }) => {
    if (request.method === 'GET' && new URL(request.url).pathname.endsWith('/quota')) {
      hits.push(request.url);
    }
  };
  server.events.on('request:start', onStart);
  return {
    hits,
    stop: () => server.events.removeListener('request:start', onStart),
  };
}

function renderQuestions(node: ReactNode) {
  return renderWithProviders(
    <>
      <Sink />
      {node}
    </>,
  );
}

async function expectNoRejection() {
  await new Promise((resolve) => setTimeout(resolve, 40));
  expect(rejections).toEqual([]);
}

beforeEach(() => {
  rejections.length = 0;
  process.on('unhandledRejection', onRejection);
});

afterEach(() => {
  process.off('unhandledRejection', onRejection);
  cleanup();
  vi.restoreAllMocks();
  registerErrorSink({ toast: () => {}, toLogin: () => {} });
});

describe('押题生成中与失败', () => {
  it('挂起生成时按钮旁显示正在生成押题', async () => {
    vi.spyOn(prepApi, 'generateQuestions').mockReturnValue(new Promise(() => {}) as never);
    renderQuestions(<QuestionsView card={card()} />);
    const button = (await screen.findByTestId('questions-generate')) as HTMLButtonElement;
    expect(screen.queryByTestId('questions-generating')).toBeNull();
    fireEvent.click(button);
    const live = await screen.findByTestId('questions-generating');
    expect(live.getAttribute('data-copy-key')).toBe('prep.questions_generating');
    expect(live.textContent).toBe(t('prep.questions_generating'));
    expect(live.getAttribute('aria-live')).toBe('polite');
    expect(live.getAttribute('aria-busy')).toBe('true');
    expect(button.disabled).toBe(true);
    await expectNoRejection();
    expect(screen.getByTestId('questions-generating')).toBeTruthy();
  });

  it('questions_status 为 generating 时不点击也显示同一句', async () => {
    renderQuestions(<QuestionsView card={card({ questions_status: 'generating' })} />);
    const live = screen.getByTestId('questions-generating');
    expect(live.textContent).toBe(t('prep.questions_generating'));
    expect(live.getAttribute('aria-live')).toBe('polite');
    expect(live.getAttribute('aria-busy')).toBe('true');
    expect((screen.getByTestId('questions-generate') as HTMLButtonElement).disabled).toBe(true);
    await expectNoRejection();
  });

  it.each([
    {
      name: '429 QUOTA_EXCEEDED',
      error: new ApiError(429, { code: 'QUOTA_EXCEEDED', message: '' }),
      key: 'quota.exhausted' as const,
      text: t('quota.exhausted', { 功能: QUOTA_LABEL.questions_daily }),
      toast: true,
    },
    {
      name: '502 AI_UPSTREAM_ERROR',
      error: new ApiError(502, { code: 'AI_UPSTREAM_ERROR', message: '' }),
      key: 'prep.failed' as const,
      text: t('prep.failed'),
      toast: false,
    },
    {
      name: 'TypeError',
      error: new TypeError('Failed to fetch'),
      key: 'common.error' as const,
      text: t('common.error'),
      toast: true,
    },
  ])('$name 显示对应文案且没有未处理的拒绝', async ({ error, key, text, toast }) => {
    const quota = watchQuota();
    vi.spyOn(prepApi, 'generateQuestions').mockRejectedValue(error);
    renderQuestions(<QuestionsView card={card()} />);
    fireEvent.click(await screen.findByTestId('questions-generate'));
    const inline = await screen.findByTestId('questions-error');
    expect(inline.getAttribute('data-copy-key')).toBe(key);
    expect(inline.textContent).toBe(text);
    expect(screen.queryByTestId('questions-generating')).toBeNull();
    expect((screen.getByTestId('questions-generate') as HTMLButtonElement).disabled).toBe(false);
    if (toast) {
      await waitFor(() => expect(screen.getByRole('status').textContent).toBe(text));
      expect(screen.getByRole('status').getAttribute('data-copy-key')).toBe(key);
    } else {
      expect(screen.queryByRole('status')).toBeNull();
    }
    await waitFor(() => expect(quota.hits.length).toBeGreaterThanOrEqual(2));
    await expectNoRejection();
    quota.stop();
  });
});
