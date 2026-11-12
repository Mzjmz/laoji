// @vitest-environment jsdom
/** T84-03 岗位卡详情：pending、404、500。沿用现有 MSW。 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { CardStage } from '@/components/prep/CardStage';
import { chooseCardId } from '@/components/prep/model';
import { COPY } from '@/lib/generated/error-map';
import { server } from '@/mocks/node';
import { renderWithProviders } from './render-with-providers';

const MISSING = '00000000-0000-4000-8000-00000000d403';
const GET = '*/api/v1/job-cards/:jobCardId';

function failBody() {
  return HttpResponse.json(
    { code: 'INTERNAL_ERROR', message: 'x', details: {}, request_id: 't8403' },
    { status: 500 },
  );
}

afterEach(() => cleanup());

describe('T84-03 岗位卡详情状态', () => {
  it('刷新后 session 里已删除的卡仍被选中', () => {
    expect(chooseCardId(['b'], 'a', null)).toBe('a');
    expect(chooseCardId(['b'], 'a', 'a')).toBe('a');
    expect(chooseCardId(['b'], 'b', 'a')).toBe('b');
    expect(chooseCardId([], null, null)).toBeNull();
  });

  it('pending 显示 common.loading 和骨架', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.get(GET, async () => {
        await gate;
        return failBody();
      }),
    );
    try {
      renderWithProviders(<CardStage id={MISSING} view="analysis" pollMs={60_000} />);
      const box = await screen.findByTestId('card-detail-pending');
      expect(box.querySelector('[data-copy-key="common.loading"]')?.textContent).toBe(
        COPY['common.loading'],
      );
      expect(box.querySelector('[data-copy-key="common.loading"]')?.getAttribute('aria-live')).toBe(
        'polite',
      );
      expect(box.querySelector('[role="status"]')).toBeNull();
      expect(box.querySelector('[aria-busy]')).toBeNull();
      expect(box.querySelector('.animate-pulse')).toBeTruthy();
    } finally {
      release();
    }
  });

  it('404 显示 common.not_found，返回列表会回调', async () => {
    const onBack = vi.fn();
    renderWithProviders(<CardStage id={MISSING} view="analysis" pollMs={60_000} onBack={onBack} />);
    const box = await screen.findByTestId('detail-missing');
    expect(box.getAttribute('data-cell')).toBe('S39');
    expect(box.querySelector('[data-copy-key="common.not_found"]')?.textContent).toBe(
      COPY['common.not_found'],
    );
    fireEvent.click(screen.getByTestId('detail-back'));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('500 显示 common.load_failed，点重试会再请求', async () => {
    let hits = 0;
    server.use(
      http.get(GET, () => {
        hits += 1;
        return failBody();
      }),
    );
    renderWithProviders(<CardStage id={MISSING} view="analysis" pollMs={60_000} />);
    const box = await screen.findByTestId('card-detail-failed');
    expect(box.querySelector('[data-copy-key="common.load_failed"]')?.textContent).toBe(
      COPY['common.load_failed'],
    );
    const before = hits;
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(hits).toBeGreaterThan(before));
  });
});
