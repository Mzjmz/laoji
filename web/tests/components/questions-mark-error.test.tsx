// @vitest-environment jsdom
/**
 * FX90-03：练习状态 PATCH 失败时乐观标记回滚，并显示 common.error。
 * 生成按钮的进行中和失败提示不在这里改（T86-02）。
 */
import { useEffect, useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { QuestionsView } from '@/components/prep/QuestionsView';
import { ToastProvider } from '@/components/ui/Toast';
import { makeQueryClient, qk } from '@/lib/api/hooks';
import * as prepApi from '@/lib/api/prep';
import { ApiError } from '@/lib/errors';
import { t } from '@/lib/i18n';
import type { PrepCard } from '@/lib/prep/types';
import { _queue, _resetTrack } from '@/lib/track';
import { mockPrep } from '@/mocks/fe-a-prep';

const QID = '00000000-0000-4000-8000-0000000000a1';

const rejections: unknown[] = [];

function onRejection(reason: unknown) {
  rejections.push(reason);
}

function seedCard(): PrepCard {
  return mockPrep.seed({
    questions_status: 'ready',
    questions: [
      {
        id: QID,
        category: 'technical',
        stem: '分区字段为什么不能进埋点',
        skill: '考察点Hive虚构标记',
        basis: 'jd',
        points: ['回答要点虚构标记不得出现'],
        status: 'viewed',
      },
    ],
  });
}

function statusOf(client: ReturnType<typeof makeQueryClient>, cardId: string) {
  return client
    .getQueryData<PrepCard>(qk.jobCard(cardId))
    ?.questions?.find((item) => item.id === QID)?.status;
}

/** 岗位卡来自同一条 query 缓存，标记的乐观更新和回滚才会反映到下拉框。 */
function LiveCard({
  client,
  card,
}: {
  client: ReturnType<typeof makeQueryClient>;
  card: PrepCard;
}) {
  const [live, setLive] = useState(card);
  useEffect(
    () =>
      client.getQueryCache().subscribe(() => {
        setLive(client.getQueryData<PrepCard>(qk.jobCard(card.id!)) ?? card);
      }),
    [client, card],
  );
  return <QuestionsView card={live} />;
}

function renderMarked(card: PrepCard) {
  const client = makeQueryClient();
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  client.setQueryData(qk.jobCard(card.id!), card);
  const view = renderWith(client, <LiveCard client={client} card={card} />);
  return { client, ...view };
}

function renderWith(client: ReturnType<typeof makeQueryClient>, node: ReactNode) {
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>{node}</ToastProvider>
    </QueryClientProvider>,
  );
}

function holdPatch() {
  let rejectPatch: (reason: unknown) => void = () => {};
  const spy = vi.spyOn(prepApi, 'patchQuestion').mockImplementation(
    () =>
      new Promise<void>((_, reject) => {
        rejectPatch = reject;
      }),
  );
  return {
    spy,
    fail(reason: unknown) {
      rejectPatch(reason);
    },
  };
}

beforeEach(() => {
  rejections.length = 0;
  _resetTrack();
  process.on('unhandledRejection', onRejection);
});

afterEach(() => {
  process.off('unhandledRejection', onRejection);
  cleanup();
  vi.restoreAllMocks();
  _resetTrack();
});

describe('押题标记失败回滚', () => {
  it.each([
    {
      name: '500 INTERNAL_ERROR',
      error: new ApiError(500, { code: 'INTERNAL_ERROR', message: 'mark failed raw' }),
      raw: 'mark failed raw',
    },
    {
      name: 'TypeError',
      error: new TypeError('Failed to fetch'),
      raw: 'Failed to fetch',
    },
  ])('$name 回到原状态并显示 common.error，生成按钮仍可点', async ({ error, raw }) => {
    const card = seedCard();
    const { client } = renderMarked(card);
    const select = screen.getByTestId(`practice-${QID}`) as HTMLSelectElement;
    expect(select.value).toBe('viewed');
    expect(select.disabled).toBe(false);

    const patch = holdPatch();
    fireEvent.change(select, { target: { value: 'mastered' } });
    await waitFor(() => expect(select.value).toBe('mastered'));
    expect(statusOf(client, card.id!)).toBe('mastered');

    patch.fail(error);
    const alert = await screen.findByTestId('question-mark-error');
    expect(select.value).toBe('viewed');
    expect(statusOf(client, card.id!)).toBe('viewed');
    expect(alert.getAttribute('data-copy-key')).toBe('common.error');
    expect(alert.textContent).toBe(t('common.error'));
    expect(alert.getAttribute('role')).toBe('alert');
    expect(document.body.textContent).not.toContain(raw);
    expect(_queue().filter((event) => event.name === 'question_mark')).toEqual([]);

    fireEvent.change(select, { target: { value: 'unpracticed' } });
    await waitFor(() => expect(select.value).toBe('unpracticed'));
    expect(patch.spy).toHaveBeenCalledTimes(2);
    patch.fail(error);
    await waitFor(() => expect(select.value).toBe('viewed'));
    expect(statusOf(client, card.id!)).toBe('viewed');
    expect(screen.getByTestId('question-mark-error').textContent).toBe(t('common.error'));

    const generate = screen.getByTestId('questions-generate') as HTMLButtonElement;
    expect(generate.disabled).toBe(false);
    expect(generate.textContent).toBe('重新生成');
    expect(screen.queryByTestId('questions-generating')).toBeNull();
    expect(screen.queryByTestId('questions-error')).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(rejections).toEqual([]);
  });
});
