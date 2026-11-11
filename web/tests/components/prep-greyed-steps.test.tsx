// @vitest-environment jsdom
/**
 * AC-09-12（PRD v2.7 §1.1、prep-01）：
 * ③④⑤以及 P1 未交付（feature_questions_enabled=false）时的 ②
 * 灰态、标 prep.coming_soon、不可点。点击不发请求、不报埋点。
 * 页面正文无「二期」。直接打开 /prep/questions 回到 /prep。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import QuestionsPage from '@/app/prep/questions/page';
import { PrepApp } from '@/components/prep/PrepApp';
import { request } from '@/lib/api/client';
import { t } from '@/lib/i18n';
import * as track from '@/lib/track';
import { mockPrep } from '@/mocks/fe-a-prep';
import { renderWithProviders } from './render-with-providers';

const push = vi.hoisted(() => vi.fn());
const replace = vi.hoisted(() => vi.fn());

vi.mock('next/navigation', () => ({
  usePathname: () => '/prep',
  useRouter: () => ({ replace, push, refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(),
  redirect: (url: string) => {
    const err = new Error('NEXT_REDIRECT');
    (err as Error & { digest: string }).digest = `NEXT_REDIRECT;replace;${url};307;`;
    throw err;
  },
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

/** 界面禁止出现的分期说法（PRD：不出现「二期」）。 */
const PHASE2 = /二期|phase[-\s]?2/i;

function expectLockedSteps() {
  const row = screen.getByTestId('steps-locked');
  expect(row.getAttribute('data-copy-key')).toBe('prep.steps_locked');
  expect(row.textContent).toBe(t('prep.steps_locked'));
  expect(row.getAttribute('aria-disabled')).toBe('true');
  expect(row.closest('a, button')).toBeNull();
  expect(row.querySelector('a, button')).toBeNull();
  expect(screen.queryByTestId('step-2')).toBeNull();
  expect(screen.queryByTestId('step-3')).toBeNull();
  expect(screen.queryByTestId('step-4')).toBeNull();
  expect(screen.queryByTestId('step-5')).toBeNull();
  expect(screen.queryByRole('link', { name: '面试押题' })).toBeNull();
  const hrefs = [...document.querySelectorAll('a')].map((a) => a.getAttribute('href'));
  expect(hrefs).not.toContain('/prep/questions');
  return row;
}

function renderPrep() {
  return renderWithProviders(<PrepApp />);
}

describe('AC-09-12 灰态步骤不可点且不发请求', () => {
  beforeEach(() => {
    sessionStorage.clear();
    track._resetTrack();
    push.mockClear();
    replace.mockClear();
    mockPrep.setQuestionsEnabled(false);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('AC-09-12 未开放步骤折成一行 prep.steps_locked 且不可点', async () => {
    renderPrep();
    await screen.findByTestId('prep-steps');
    expectLockedSteps();
    const step1 = screen.getByTestId('step-1');
    expect(step1.tagName).toBe('A');
    expect(step1.getAttribute('href')).toBe('/prep');
    expect(screen.getByTestId('prep-steps').textContent).toContain(t('prep.progress_rule'));
    expect(screen.getByTestId('prep-steps').textContent).not.toContain('清单都 ready');
  });

  it('AC-09-12 P1 未交付时②收进折叠行且不可点', async () => {
    renderPrep();
    await screen.findByTestId('steps-locked');
    const cfg = await request<{ feature_questions_enabled?: boolean }>('get', '/config/public');
    expect(cfg.feature_questions_enabled).toBe(false);
    expectLockedSteps();
  });

  it('AC-09-12 点击灰态②③④⑤不发请求且不报埋点', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const trackSpy = vi.spyOn(track, 'track');
    renderPrep();
    await screen.findByTestId('prep-steps');
    await waitFor(() => {
      const urls = fetchSpy.mock.calls.map((c) => String(c[0]));
      expect(urls.some((u) => u.includes('/job-cards'))).toBe(true);
      expect(urls.some((u) => u.includes('/config/public'))).toBe(true);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });

    const fetchBefore = fetchSpy.mock.calls.length;
    const trackBefore = trackSpy.mock.calls.length;
    const queueBefore = track._queue().length;
    const pushBefore = push.mock.calls.length;
    const replaceBefore = replace.mock.calls.length;
    const hrefBefore = window.location.href;

    const step = screen.getByTestId('steps-locked');
    fireEvent.click(step);
    fireEvent.keyDown(step, { key: 'Enter' });
    fireEvent.keyDown(step, { key: ' ' });
    fireEvent.keyUp(step, { key: 'Enter' });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    expect(fetchSpy.mock.calls.length - fetchBefore).toBe(0);
    expect(trackSpy.mock.calls.length - trackBefore).toBe(0);
    expect(track._queue()).toHaveLength(queueBefore);
    expect(push.mock.calls.length).toBe(pushBefore);
    expect(replace.mock.calls.length).toBe(replaceBefore);
    expect(window.location.href).toBe(hrefBefore);
  });

  it('AC-09-12 备战页正文没有二期字样', async () => {
    renderPrep();
    await screen.findByTestId('prep-app');
    await screen.findByTestId('prep-steps');
    const page = document.body.textContent ?? '';
    expect(page).not.toMatch(PHASE2);
    expect(screen.getByTestId('prep-steps').textContent ?? '').not.toMatch(PHASE2);
  });

  it('AC-09-12 直接访问 /prep/questions 重定向到 /prep', async () => {
    replace.mockClear();
    renderWithProviders(<QuestionsPage />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/prep'));
    expect(screen.queryByTestId('questions-panel')).toBeNull();
    expect(screen.queryByTestId('prep-app')).toBeNull();
  });
});
