// @vitest-environment jsdom
/**
 * UX90-04：生成中显示已等待时长，只给停止。
 * 计时用真实定时器。不把等待拨成失败。
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, type ReactElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { PrepApp } from '@/components/prep/PrepApp';
import { prepGenerateStartedAt, type GenerateClock } from '@/components/prep/CardStage';
import { ToastProvider, useToast } from '@/components/ui/Toast';
import { makeQueryClient } from '@/lib/api/hooks';
import { registerErrorSink } from '@/lib/errors';
import { t } from '@/lib/i18n';
import { mockPrep } from '@/mocks/fe-a-prep';
import { server } from '@/mocks/node';

vi.mock('next/navigation', () => ({
  usePathname: () => '/prep',
  useRouter: () => ({ replace: () => {}, push: () => {}, refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children?: ReactNode;
  } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

function renderApp(ui: ReactElement) {
  const qc = makeQueryClient();
  function Sink() {
    const toast = useToast();
    useEffect(() => {
      registerErrorSink({
        toast: (text, key) => toast(text, key),
        toLogin: () => {},
      });
    }, [toast]);
    return null;
  }
  return render(
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <Sink />
        {ui}
      </ToastProvider>
    </QueryClientProvider>,
  );
}

function clock(): GenerateClock {
  return { id: '', sawIdle: false, origin: null };
}

function secondsIn(text: string | null | undefined) {
  const matched = text?.match(/已进行 (\d+) 分 (\d+) 秒/);
  if (!matched) return null;
  return Number(matched[1]) * 60 + Number(matched[2]);
}

const runningCard = {
  title: '生成中',
  phase: 'running' as const,
  analyze_status: 'generating' as const,
  step_status: { breakdown: 'ok' as const, match: 'ok' as const, plan: 'ok' as const },
  progress: 0 as const,
};

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  registerErrorSink({ toast: () => {}, toLogin: () => {} });
});

describe('prepGenerateStartedAt', () => {
  it('刷新后用 updated_at，本次进入 generating 用本地时间，之后不重置', () => {
    const now = Date.parse('2026-11-11T08:00:00.000Z');
    const updatedAt = new Date(now - 130_000).toISOString();
    const fresh = clock();
    expect(prepGenerateStartedAt(fresh, 'card', false, false, updatedAt, now)).toBeNull();
    expect(prepGenerateStartedAt(fresh, 'card', true, true, updatedAt, now)).toBe(updatedAt);
    const bumped = new Date(now).toISOString();
    expect(prepGenerateStartedAt(fresh, 'card', true, true, bumped, now + 5_000)).toBe(updatedAt);

    const live = clock();
    prepGenerateStartedAt(live, 'card', true, false, updatedAt, now);
    expect(prepGenerateStartedAt(live, 'card', true, true, updatedAt, now)).toBe(
      new Date(now).toISOString(),
    );
  });
});

describe('生成中的已等待时长和停止', () => {
  it('显示已等待时长且会增加，不含「1 分钟」，不出现 prep.task_in_progress', async () => {
    const started = Date.now() - 65_000;
    const card = mockPrep.seed({
      ...runningCard,
      updated_at: new Date(started).toISOString(),
    });
    sessionStorage.setItem('laoji.prep.card', card.id!);
    const first = renderApp(<PrepApp pollMs={60_000} />);
    await waitFor(() =>
      expect(secondsIn(screen.getByTestId('prep-running').textContent)).toBeGreaterThanOrEqual(65),
    );
    const seen = secondsIn(screen.getByTestId('prep-running').textContent);
    expect(seen).not.toBeNull();
    await waitFor(
      () => {
        const next = secondsIn(screen.getByTestId('prep-running').textContent);
        expect(next).not.toBeNull();
        expect(next as number).toBeGreaterThan(seen as number);
      },
      { timeout: 2500 },
    );
    expect(screen.getByTestId('prep-running').textContent).not.toContain('1 分钟');
    expect(document.body.textContent).not.toContain('大约需要');
    expect(screen.queryByText(t('prep.task_in_progress'))).toBeNull();
    expect(screen.queryByText(t('prep.failed'))).toBeNull();
    expect(screen.queryByRole('button', { name: '继续等' })).toBeNull();
    expect(screen.queryByTestId('generate')).toBeNull();
    expect(screen.queryByTestId('retry-step')).toBeNull();
    expect(screen.getByTestId('stop-generate').textContent).toBe(t('common.stop'));
    first.unmount();

    renderApp(<PrepApp pollMs={60_000} />);
    await waitFor(() =>
      expect(secondsIn(screen.getByTestId('prep-running').textContent)).toBeGreaterThanOrEqual(65),
    );
    expect(screen.queryByText(t('prep.failed'))).toBeNull();
  }, 10_000);

  it('点停止调用 cancel，卡片仍在生成时不改口成失败，额度不结算', async () => {
    const cancels: string[] = [];
    const watch = ({ request }: { request: Request }) => {
      if (request.method === 'POST' && request.url.includes('/cancel')) cancels.push(request.url);
    };
    server.events.on('request:start', watch);
    const card = mockPrep.seed({ title: '可停止', analyze_status: 'none', phase: 'done' });
    sessionStorage.setItem('laoji.prep.card', card.id!);
    renderApp(<PrepApp pollMs={60_000} />);
    fireEvent.click(await screen.findByTestId('generate'));
    fireEvent.click(await screen.findByTestId('stop-generate'));
    await waitFor(() =>
      expect(cancels.some((url) => url.includes(`/job-cards/${card.id}/cancel`))).toBe(true),
    );
    expect(screen.queryByText(t('prep.failed'))).toBeNull();
    expect(screen.getByTestId('prep-running')).toBeTruthy();
    expect(mockPrep.quota()).toMatchObject({ used: 0, reserved: 1 });
    server.events.removeListener('request:start', watch);
  });

  it('停止接口带回失败卡时只出一处失败提示和重新生成', async () => {
    const card = mockPrep.seed({ ...runningCard, title: '会失败' });
    sessionStorage.setItem('laoji.prep.card', card.id!);
    server.use(
      http.post('*/api/v1/job-cards/:jobCardId/cancel', () =>
        HttpResponse.json(
          {
            ...card,
            phase: 'failed',
            analyze_status: 'failed',
            step_status: { breakdown: 'failed', match: 'skipped', plan: 'skipped' },
          },
          { status: 202 },
        ),
      ),
    );
    renderApp(<PrepApp pollMs={60_000} />);
    fireEvent.click(await screen.findByTestId('stop-generate'));
    await waitFor(() => expect(screen.getAllByText(t('prep.failed'))).toHaveLength(1));
    expect(document.querySelectorAll('[data-copy-key="prep.failed"]')).toHaveLength(1);
    expect(screen.getByTestId('generate').textContent).toContain('重新生成');
    expect(screen.queryByTestId('retry-step')).toBeNull();
    expect(screen.queryByTestId('prep-running')).toBeNull();
    expect(screen.queryByText(t('prep.task_in_progress'))).toBeNull();
    expect(screen.queryByRole('button', { name: '继续等' })).toBeNull();
    expect(screen.queryByText('继续等')).toBeNull();
  });

  it('last_error 为 common.stopped 时显示已停止，刷新后不变成 qa.interrupted', async () => {
    const card = mockPrep.seed({
      title: '已停止',
      phase: 'failed',
      analyze_status: 'failed',
      step_status: { breakdown: 'failed', match: 'skipped', plan: 'skipped' },
      last_error: 'common.stopped',
    });
    sessionStorage.setItem('laoji.prep.card', card.id!);
    const first = renderApp(<PrepApp pollMs={60_000} />);
    await waitFor(() =>
      expect(document.querySelector('[data-copy-key="common.stopped"]')?.textContent).toBe(
        t('common.stopped'),
      ),
    );
    expect(document.querySelector('[data-copy-key="qa.interrupted"]')).toBeNull();
    expect(document.querySelector('[data-copy-key="prep.failed"]')).toBeNull();
    first.unmount();
    renderApp(<PrepApp pollMs={60_000} />);
    await waitFor(() =>
      expect(document.querySelector('[data-copy-key="common.stopped"]')?.textContent).toBe(
        t('common.stopped'),
      ),
    );
    expect(document.querySelector('[data-copy-key="qa.interrupted"]')).toBeNull();
  });
});
