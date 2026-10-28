// @vitest-environment jsdom
/**
 * 主流程 G（AC-09-15 / AC-09-10b）：岗位卡 → 押题 → 展开考察点 → 标记掌握，刷新后仍在。
 * questions_daily 用尽时再生成按钮置灰（S36）。
 * 不覆盖 #460 的服务端 PATCH 矩阵（三态往返、跨用户 404、缺卡缺题未登录非法状态）。
 * 文案只用附录 F 已有 key。
 */
import {
  useEffect,
  useState,
  type AnchorHTMLAttributes,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { usePathname } from 'next/navigation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PrepPage from '@/app/prep/page';
import QuestionsPage from '@/app/prep/questions/page';
import { getJobCard } from '@/lib/api/prep';
import { t } from '@/lib/i18n';
import type { PrepCard } from '@/lib/prep/types';
import { mockPrep } from '@/mocks/fe-a-prep';
import { server } from '@/mocks/node';
import { renderWithProviders } from '../components/render-with-providers';

const flow = vi.hoisted(() => {
  let path = '/prep';
  const listeners = new Set<() => void>();
  return {
    path: () => path,
    go(href: string) {
      path = href.split('?')[0] || '/prep';
      listeners.forEach((fn) => fn());
    },
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    reset() {
      path = '/prep';
      listeners.clear();
    },
  };
});

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({}),
  usePathname: () => {
    const [, bump] = useState(0);
    useEffect(() => flow.subscribe(() => bump((n) => n + 1)), []);
    return flow.path();
  },
  useRouter: () => ({
    push: (href: string) => flow.go(href),
    replace: (href: string) => flow.go(href),
    refresh: () => {},
    prefetch: () => undefined,
  }),
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  },
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    onClick,
    ...rest
  }: {
    href: string;
    children?: ReactNode;
    onClick?: (event: MouseEvent<HTMLAnchorElement>) => void;
  } & AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a
      href={href}
      {...rest}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        event.preventDefault();
        flow.go(href);
      }}
    >
      {children}
    </a>
  ),
}));

const TITLE = '虚构数仓岗';
const HIT = '00000000-0000-4000-8000-0000000000a2';
const SIDE = '00000000-0000-4000-8000-0000000000a4';
const ENTRY = '00000000-0000-4000-8000-0000000000e1';
const POINT = '先核对指标口径';

function question(
  id: string,
  category: 'project' | 'technical',
  over: Partial<NonNullable<PrepCard['questions']>[number]> = {},
) {
  return {
    id,
    category,
    stem: `${category} 考察题 ${id.slice(-2)}`,
    skill: 'Hive',
    basis: 'jd' as const,
    entry_ids: [] as string[],
    points: [POINT],
    status: 'unpracticed' as const,
    ...over,
  };
}

function PrepFlow() {
  const path = usePathname();
  if (path.startsWith('/prep/questions')) return <QuestionsPage />;
  return <PrepPage />;
}

function stubQuestionsQuota(remaining: number) {
  server.use(
    http.get('*/api/v1/quota', () =>
      HttpResponse.json({
        date: '2026-10-28',
        reset_at: '2026-10-28T16:00:00Z',
        items: [
          { key: 'jobprep_daily', used: 0, reserved: 0, limit: 10, remaining: 10, warn80: false },
          {
            key: 'questions_daily',
            used: 5 - remaining,
            reserved: 0,
            limit: 5,
            remaining,
            warn80: false,
          },
          { key: 'qa_daily', used: 0, reserved: 0, limit: 50, remaining: 50, warn80: false },
          { key: 'organize_daily', used: 0, reserved: 0, limit: 30, remaining: 30, warn80: false },
          { key: 'ppt_daily', used: 0, reserved: 0, limit: 3, remaining: 3, warn80: false },
          { key: 'export_daily', used: 0, reserved: 0, limit: 5, remaining: 5, warn80: false },
        ],
      }),
    ),
  );
}

function callUrl(input: unknown) {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  if (input instanceof Request) return input.url;
  return String(input);
}

function questionPosts(spy: { mock: { calls: unknown[][] } }) {
  return spy.mock.calls.filter((call) => {
    const url = callUrl(call[0]);
    const init = call[1] as RequestInit | undefined;
    const method = (
      init?.method ?? (call[0] instanceof Request ? call[0].method : 'GET')
    ).toUpperCase();
    return method === 'POST' && /\/questions(?:\?|$)/.test(url);
  });
}

beforeEach(() => {
  sessionStorage.clear();
  flow.reset();
  mockPrep.setQuestionsEnabled(true);
  mockPrep.seed({
    title: TITLE,
    analyze_status: 'ready',
    questions_status: 'ready',
    generic_questions: false,
    step_status: { breakdown: 'ok', match: 'ok', plan: 'ok' },
    questions: [
      question(HIT, 'project', { basis: 'entry', entry_ids: [ENTRY] }),
      question(SIDE, 'technical'),
    ],
  });
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  flow.reset();
});

describe('押题主流程', () => {
  it('AC-09-10b AC-09-15 主流程 G：岗位卡进入押题，展开考察点，标记掌握后刷新仍在，次数用尽再生成置灰（S36）', async () => {
    renderWithProviders(<PrepFlow />);
    expect(await screen.findByRole('heading', { name: '岗位解析' })).toBeTruthy();
    expect((await screen.findByTestId('card-list')).textContent).toContain(TITLE);
    const step = screen.getByTestId('step-2');
    expect(step.tagName).toBe('A');
    expect(step.getAttribute('href')).toBe('/prep/questions');
    expect(step.getAttribute('data-cell')).toBeNull();

    fireEvent.click(step);
    expect(await screen.findByRole('heading', { name: '面试押题' })).toBeTruthy();
    expect(await screen.findByTestId('questions-panel')).toBeTruthy();
    expect(screen.getByTestId('question-count-project').textContent).toBe('1');
    expect(screen.queryByText(POINT)).toBeNull();

    const toggle = screen.getByTestId(`expand-${HIT}`);
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const focus = screen.getByTestId(`focus-${HIT}`);
    expect(focus.textContent).toContain('考察点');
    expect(focus.textContent).toContain(POINT);
    expect(
      screen.getByTestId(`entry-ids-${HIT}`).querySelector(`[data-entry-id="${ENTRY}"]`),
    ).toBeTruthy();
    expect(screen.getByTestId(`practice-${HIT}`)).toHaveProperty('value', 'unpracticed');
    expect(screen.getByTestId(`practice-${SIDE}`)).toHaveProperty('value', 'unpracticed');

    const generate = screen.getByTestId('questions-generate');
    expect((generate as HTMLButtonElement).disabled).toBe(false);
    expect(generate.getAttribute('data-cell')).toBeNull();

    fireEvent.change(screen.getByTestId(`practice-${HIT}`), { target: { value: 'mastered' } });
    await waitFor(() =>
      expect(screen.getByTestId(`practice-${HIT}`)).toHaveProperty('value', 'mastered'),
    );
    const cardId = mockPrep.cardIds()[0] ?? '';
    const stored = await getJobCard(cardId);
    expect(stored.questions?.find((item) => item.id === HIT)?.status).toBe('mastered');
    expect(stored.questions?.find((item) => item.id === SIDE)?.status).toBe('unpracticed');
    expect(stored.questions?.find((item) => item.id === HIT)?.entry_ids).toEqual([ENTRY]);
    expect(stored.questions?.find((item) => item.id === HIT)?.points).toEqual([POINT]);

    cleanup();
    renderWithProviders(<PrepFlow />);
    expect(await screen.findByTestId(`practice-${HIT}`)).toHaveProperty('value', 'mastered');
    expect(screen.getByTestId(`practice-${SIDE}`)).toHaveProperty('value', 'unpracticed');
    fireEvent.click(screen.getByTestId(`expand-${HIT}`));
    expect(screen.getByTestId(`focus-${HIT}`).textContent).toContain(POINT);
    expect(
      screen.getByTestId(`entry-ids-${HIT}`).querySelector(`[data-entry-id="${ENTRY}"]`),
    ).toBeTruthy();

    stubQuestionsQuota(0);
    cleanup();
    const spy = vi.spyOn(globalThis, 'fetch');
    renderWithProviders(<PrepFlow />);
    const blocked = await screen.findByTestId('questions-generate');
    await waitFor(() => expect(blocked.getAttribute('data-cell')).toBe('S36'));
    expect((blocked as HTMLButtonElement).disabled).toBe(true);
    expect(blocked.textContent).toContain('重新生成');
    expect(document.querySelector('[data-copy-key="quota.exhausted"]')?.textContent).toBe(
      t('quota.exhausted', { 功能: '押题' }),
    );
    expect(screen.getByTestId(`practice-${HIT}`)).toHaveProperty('value', 'mastered');
    const before = questionPosts(spy).length;
    fireEvent.click(blocked);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(questionPosts(spy).length).toBe(before);
    spy.mockRestore();
  });
});
