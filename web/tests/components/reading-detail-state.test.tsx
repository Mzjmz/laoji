// @vitest-environment jsdom
/** T84-03 读书详情：pending、404、500。沿用现有 MSW。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { COPY } from '@/lib/generated/error-map';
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

import { ReadingScreen } from '@/app/reading/_components/ReadingScreen';

const MISSING = '00000000-0000-4000-8000-00000000d403';
const GET = '*/api/v1/conversations/:conversationId';

function failBody() {
  return HttpResponse.json(
    { code: 'INTERNAL_ERROR', message: 'x', details: {}, request_id: 't8403' },
    { status: 500 },
  );
}

beforeEach(() => {
  nav.pathname = '/reading';
  nav.reset(`c=${MISSING}`);
});
afterEach(() => cleanup());

describe('T84-03 读书详情状态', () => {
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
      renderWithProviders(<ReadingScreen />);
      const box = await screen.findByTestId('reading-detail-pending');
      expect(box.querySelector('[data-copy-key="common.loading"]')?.textContent).toBe(
        COPY['common.loading'],
      );
      expect(box.querySelector('.animate-pulse')).toBeTruthy();
      expect(screen.queryByRole('heading', { level: 1, name: '读书' })).toBeNull();
    } finally {
      release();
    }
  });

  it('404 显示 common.not_found，并链回列表', async () => {
    renderWithProviders(<ReadingScreen />);
    const box = await screen.findByTestId('detail-missing');
    expect(box.getAttribute('data-cell')).toBe('S39');
    expect(box.querySelector('[data-copy-key="common.not_found"]')?.textContent).toBe(
      COPY['common.not_found'],
    );
    expect(screen.getByTestId('detail-back').getAttribute('href')).toBe('/reading');
  });

  it('500 显示 common.load_failed，点重试会再请求', async () => {
    let hits = 0;
    server.use(
      http.get(GET, () => {
        hits += 1;
        return failBody();
      }),
    );
    renderWithProviders(<ReadingScreen />);
    const box = await screen.findByTestId('reading-detail-failed');
    expect(box.querySelector('[data-copy-key="common.load_failed"]')?.textContent).toBe(
      COPY['common.load_failed'],
    );
    const before = hits;
    fireEvent.click(within(box).getByRole('button', { name: '重试' }));
    await waitFor(() => expect(hits).toBeGreaterThan(before));
  });
});
