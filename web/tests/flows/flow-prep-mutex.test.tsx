// @vitest-environment jsdom
/**
 * AC-09-51 / AC-09-53(a)：同一张岗位卡的预留互斥，走岗位解析、匹配页和设置页。
 * 解析页先发起一轮。匹配页仍拿着发起前的卡片，再点一次生成。
 * 设置页读 jobprep_daily 的已用次数。文案只允许附录 F（error-map）里已有的 key。
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { useEffect, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import SettingsAccountPage from '@/app/settings/page';
import SettingsLayout from '@/app/settings/layout';
import { PrepApp } from '@/components/prep/PrepApp';
import { ToastProvider, useToast } from '@/components/ui/Toast';
import { makeQueryClient } from '@/lib/api/hooks';
import { COPY } from '@/lib/generated/error-map';
import { registerErrorSink } from '@/lib/errors';
import { t } from '@/lib/i18n';
import { mockPrep } from '@/mocks/fe-a-prep';
import { server } from '@/mocks/node';

const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );

const ME = {
  id: 'mock-user',
  email: 'old@example.com',
  nickname: '老己',
  avatar_url: null,
  target_roles: ['dw'],
  onboarded: true,
  created_at: '2026-10-28T00:00:00.000Z',
};

type BreakdownHit = {
  status: number;
  code?: string;
  phase?: string;
  details?: { phase?: string };
};

const breakdowns: BreakdownHit[] = [];
let restoreFetch: (() => void) | null = null;
let toastImpl: (text: string, key?: string) => void = () => {};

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
      const prev = toastImpl;
      toastImpl = (text, key) => toast(text, key);
      registerErrorSink({
        toast: (text, key) => toastImpl(text, key),
        toLogin: () => {},
      });
      return () => {
        toastImpl = prev;
      };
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

function installFetchLog() {
  const prev = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await prev(input, init);
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (
      init?.method ?? (typeof input === 'string' || input instanceof URL ? 'GET' : input.method)
    ).toUpperCase();
    if (method === 'POST' && url.includes('/breakdown')) {
      const body = (await res.clone().json()) as BreakdownHit;
      breakdowns.push({
        status: res.status,
        code: body.code,
        phase: body.phase,
        details: body.details,
      });
    }
    return res;
  }) as typeof fetch;
  restoreFetch = () => {
    globalThis.fetch = prev;
  };
}

function assertAppendixF(root: ParentNode) {
  const keys = [...root.querySelectorAll('[data-copy-key]')].map(
    (node) => node.getAttribute('data-copy-key') ?? '',
  );
  expect(keys.length).toBeGreaterThan(0);
  for (const key of keys) {
    expect(key in COPY, key).toBe(true);
    expect(key).not.toBe('category.name_exists');
    expect(key).not.toBe('entry.limit');
  }
}

async function createCard(root: HTMLElement) {
  const view = within(root);
  fireEvent.click(await view.findByTestId('empty-new'));
  fireEvent.change(view.getByLabelText('岗位名'), { target: { value: '数据开发' } });
  fireEvent.change(view.getByLabelText('公司'), { target: { value: '示例公司' } });
  fireEvent.change(view.getByLabelText('JD'), { target: { value: JD } });
  fireEvent.click(view.getByRole('button', { name: '保存并解析' }));
  await waitFor(() => expect(view.queryByRole('dialog')).toBeNull());
  await view.findByTestId('generate');
}

async function readJobprep(root: HTMLElement) {
  let used = '';
  let reserved = '';
  await waitFor(() => {
    const node = root.querySelector('[data-quota-row="jobprep_daily"]');
    used = node?.getAttribute('data-used') ?? '';
    reserved = node?.getAttribute('data-reserved') ?? '';
    expect(node).toBeTruthy();
  });
  return { used, reserved };
}

function renderSettings() {
  return renderApp(
    <SettingsLayout>
      <SettingsAccountPage />
    </SettingsLayout>,
  );
}

beforeEach(() => {
  sessionStorage.clear();
  breakdowns.length = 0;
  toastImpl = () => {};
  installFetchLog();
  server.use(http.get('*/api/v1/me', () => HttpResponse.json(ME)));
});

afterEach(() => {
  restoreFetch?.();
  restoreFetch = null;
  cleanup();
  sessionStorage.clear();
  registerErrorSink({ toast: () => {}, toLogin: () => {} });
});

describe('同卡预留互斥跨页', () => {
  it('AC-09-51 同卡第二次生成返回 409 TASK_IN_PROGRESS，设置页已用次数不变', async () => {
    const analysis = renderApp(<PrepApp view="analysis" pollMs={60_000} />);
    await createCard(analysis.container);
    const cardId = mockPrep.cardIds()[0] ?? '';
    expect(cardId).not.toBe('');

    const match = renderApp(<PrepApp view="match" pollMs={60_000} />);
    const matchGenerate = (await within(match.container).findByTestId(
      'generate',
    )) as HTMLButtonElement;
    expect(matchGenerate.disabled).toBe(false);
    expect(mockPrep.quota()).toMatchObject({ used: 0, reserved: 0 });

    fireEvent.click(within(analysis.container).getByTestId('generate'));
    await waitFor(() => {
      expect(within(analysis.container).getByTestId('prep-running').textContent).toMatch(
        /已进行 \d+ 分 \d+ 秒/,
      );
      expect(
        analysis.container.querySelector('[data-copy-key="prep.generating_update"]')?.textContent,
      ).toBe(t('prep.generating_update'));
    });
    expect(analysis.container.querySelector('[data-copy-key="prep.task_in_progress"]')).toBeNull();
    expect(analysis.container.textContent).not.toContain('大约需要 1 分钟');
    const held = mockPrep.reservation(cardId);
    expect(held).toMatchObject({ status: 'reserved', phase: 'running' });
    expect(breakdowns).toEqual([expect.objectContaining({ status: 202, phase: 'running' })]);
    expect(within(analysis.container).queryByTestId('generate')).toBeNull();
    expect(within(analysis.container).getByTestId('stop-generate').textContent).toBe(
      t('common.stop'),
    );
    expect(matchGenerate.disabled).toBe(false);

    const before = renderSettings();
    const usedBefore = await readJobprep(before.container);
    expect(usedBefore).toEqual({ used: '0', reserved: '1' });
    assertAppendixF(before.container);
    before.unmount();

    fireEvent.click(matchGenerate);
    await waitFor(() => expect(breakdowns).toHaveLength(2));
    expect(breakdowns[1]).toEqual({
      status: 409,
      code: 'TASK_IN_PROGRESS',
      details: { phase: 'running' },
    });
    await waitFor(() => {
      expect(
        match.container.querySelector('[role="status"][data-copy-key="prep.task_in_progress"]')
          ?.textContent,
      ).toBe(t('prep.task_in_progress'));
    });
    expect(match.container.querySelector('[data-testid="inline-error"]')).toBeNull();
    assertAppendixF(analysis.container);
    assertAppendixF(match.container);
    expect(mockPrep.reservation(cardId)?.taskId).toBe(held?.taskId);
    expect(mockPrep.history(cardId)).toEqual([]);
    expect(mockPrep.quota()).toEqual({ used: 0, reserved: 1, limit: 10 });

    const after = renderSettings();
    expect(await readJobprep(after.container)).toEqual(usedBefore);
    assertAppendixF(after.container);
  });

  it('AC-09-53(a) 同卡 awaiting_retry 确认重新生成不是 409，设置页已用次数不变', async () => {
    mockPrep.setScenario('step2_fail');
    const analysis = renderApp(<PrepApp view="analysis" pollMs={30} />);
    await createCard(analysis.container);
    const cardId = mockPrep.cardIds()[0] ?? '';

    fireEvent.click(within(analysis.container).getByTestId('generate'));
    await waitFor(() => expect(within(analysis.container).getByTestId('retry-step')).toBeTruthy(), {
      timeout: 4000,
    });
    expect(mockPrep.reservation(cardId)).toMatchObject({
      status: 'reserved',
      phase: 'awaiting_retry',
    });
    const oldTask = mockPrep.reservation(cardId)?.taskId;
    expect(breakdowns).toEqual([expect.objectContaining({ status: 202 })]);
    expect(mockPrep.quota()).toEqual({ used: 0, reserved: 1, limit: 10 });

    const before = renderSettings();
    const usedBefore = await readJobprep(before.container);
    expect(usedBefore).toEqual({ used: '0', reserved: '1' });
    before.unmount();

    const match = renderApp(<PrepApp view="match" pollMs={60_000} />);
    fireEvent.click(await within(match.container).findByTestId('generate'));
    const dialog = await within(match.container).findByRole('dialog');
    const confirmCopy = dialog.querySelector(
      '[data-cell="J25"][data-copy-key="prep.regenerate_confirm"]',
    );
    expect(confirmCopy?.textContent).toBe(t('prep.regenerate_confirm'));
    expect(breakdowns).toHaveLength(1);
    assertAppendixF(dialog);

    fireEvent.click(within(dialog).getByTestId('regen-confirm'));
    await waitFor(() => expect(breakdowns).toHaveLength(2));
    expect(breakdowns[1]?.status).toBe(202);
    expect(breakdowns[1]?.code).toBeUndefined();
    expect(breakdowns[1]?.phase).toBe('running');
    expect(mockPrep.history(cardId).some((row) => row.releaseReason === 'user_regenerate')).toBe(
      true,
    );
    expect(mockPrep.reservation(cardId)?.taskId).not.toBe(oldTask);
    expect(mockPrep.reservation(cardId)).toMatchObject({ status: 'reserved' });
    expect(mockPrep.quota()).toEqual({ used: 0, reserved: 1, limit: 10 });
    assertAppendixF(match.container);

    const after = renderSettings();
    expect(await readJobprep(after.container)).toEqual(usedBefore);
    assertAppendixF(after.container);
  });
});
