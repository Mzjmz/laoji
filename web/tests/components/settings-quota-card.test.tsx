// @vitest-environment jsdom
/**
 * AC-15-3 / AC-16-3 / AC-16-10。设置页额度卡：剩余/上限，北京时间 0 点重置。
 * 剩余 = 上限 −（已结算 + 预留）。六行用量含 export_daily。
 * 额度卡另有「导出」链到 /settings/export。文案只用附录 F。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { t } from '@/lib/i18n';
import { QuotaCard, quotaRemaining } from '@/components/settings/QuotaCard';
import { renderWithProviders } from './render-with-providers';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/settings',
  useParams: () => ({}),
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    prefetch: () => undefined,
  }),
}));

import SettingsPage from '@/app/settings/page';

const LIMIT = {
  qa_daily: 50,
  organize_daily: 30,
  jobprep_daily: 10,
  questions_daily: 5,
  ppt_daily: 3,
  export_daily: 5,
} as const;

type Key = keyof typeof LIMIT;

const VISIBLE = [
  'qa_daily',
  'organize_daily',
  'jobprep_daily',
  'questions_daily',
  'ppt_daily',
  'export_daily',
] as const satisfies readonly Key[];

type Item = {
  key: Key;
  used: number;
  reserved: number;
  limit: number;
  remaining: number;
  warn80: boolean;
};

function item(key: Key, used: number, reserved = 0, warn80 = false, remaining?: number): Item {
  const limit = LIMIT[key];
  return {
    key,
    used,
    reserved,
    limit,
    remaining: remaining ?? quotaRemaining(limit, used, reserved),
    warn80,
  };
}

const SIX: Item[] = [
  item('qa_daily', 12, 3),
  item('organize_daily', 6, 2),
  item('jobprep_daily', 2, 1),
  item('questions_daily', 1, 1),
  item('ppt_daily', 0, 1),
  item('export_daily', 1, 1),
];

function quotaHandler(items: Item[], date = '2026-10-28') {
  return http.get('*/api/v1/quota', () =>
    HttpResponse.json({
      date,
      reset_at: '2026-10-28T16:00:00.000Z',
      items,
    }),
  );
}

function row(key: string) {
  return document.querySelector(`[data-quota-row="${key}"]`);
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('设置页额度卡', () => {
  it('AC-15-3 设置页额度显示剩余/上限，并写明北京时间 0 点重置；导出链到数据导出', async () => {
    server.use(
      http.get('*/api/v1/me', () =>
        HttpResponse.json({
          id: 'u1',
          email: 'demo@example.com',
          nickname: '老己',
          onboarded: true,
        }),
      ),
      quotaHandler(SIX),
    );
    renderWithProviders(<SettingsPage />);
    expect((await screen.findByTestId('quota-reset')).textContent).toContain(
      '每天 0 点（北京时间）重置',
    );
    await screen.findByText('问答');
    expect(document.querySelectorAll('[data-quota-row]')).toHaveLength(VISIBLE.length);
    for (const key of VISIBLE) {
      const node = row(key);
      const source = SIX.find((it) => it.key === key)!;
      const remaining = quotaRemaining(source.limit, source.used, source.reserved);
      expect(node).not.toBeNull();
      expect(node!.getAttribute('data-remaining')).toBe(String(remaining));
      expect(node!.getAttribute('data-limit')).toBe(String(source.limit));
      expect(node!.textContent).toContain(`${remaining} / ${source.limit} 剩余`);
    }
    const exportLink = screen.getByRole('link', { name: '导出' });
    expect(exportLink.getAttribute('href')).toBe('/settings/export');
    expect(exportLink.closest('section')?.getAttribute('aria-label')).toBe('今日剩余额度');
    expect(screen.queryByText(/导出 Markdown/)).toBeNull();
    expect(screen.queryByRole('button', { name: /导出/ })).toBeNull();
  });

  it('AC-16-10 jobprep 上限 10、已结算 7、预留 1 时额度卡显示剩余 2，且不因预留触发 quota.warn80', async () => {
    const items = [
      item('qa_daily', 0),
      item('organize_daily', 0),
      item('jobprep_daily', 7, 1, false),
      item('questions_daily', 0),
      item('ppt_daily', 0),
      item('export_daily', 0),
    ];
    server.use(quotaHandler(items));
    renderWithProviders(<QuotaCard />);
    const node = await screen.findByText('岗位解析');
    const card = node.closest('[data-quota-row="jobprep_daily"]');
    expect(quotaRemaining(10, 7, 1)).toBe(2);
    expect(card?.getAttribute('data-remaining')).toBe('2');
    expect(card?.getAttribute('data-used')).toBe('7');
    expect(card?.getAttribute('data-reserved')).toBe('1');
    expect(card?.textContent).toContain('2 / 10 剩余');
    expect(document.querySelector('[data-copy-key="quota.warn80"]')).toBeNull();
    expect(row('export_daily')?.textContent).toContain('5 / 5 剩余');
  });

  it('AC-16-10 提示里的 n 用上限减已结算减预留，不用响应里偏大的 remaining', async () => {
    renderWithProviders(
      <QuotaCard
        items={[
          item('qa_daily', 0),
          item('organize_daily', 0),
          item('jobprep_daily', 7, 1, true, 99),
          item('questions_daily', 0),
          item('ppt_daily', 0),
          item('export_daily', 4, 0, true, 99),
        ]}
      />,
    );
    const card = await screen.findByText('2 / 10 剩余');
    expect(card.closest('[data-quota-row]')?.getAttribute('data-remaining')).toBe('2');
    expect(screen.getByText(t('quota.warn80', { 功能: '岗位解析', n: 2 }))).toBeTruthy();
    expect(screen.queryByText(/还剩 99 次/)).toBeNull();
    expect(quotaRemaining(5, 4, 0)).toBe(1);
    expect(row('export_daily')?.getAttribute('data-remaining')).toBe('1');
    expect(row('export_daily')?.textContent).toContain('1 / 5 剩余');
    expect(screen.getByText(t('quota.warn80', { 功能: '导出', n: 1 }))).toBeTruthy();
  });

  it('AC-15-3 剩余为 0 时提示 quota.exhausted，文案含北京时间 0 点', async () => {
    server.use(quotaHandler([item('qa_daily', 50, 0), item('export_daily', 5, 0)]));
    renderWithProviders(<QuotaCard />);
    await screen.findByText('0 / 5 剩余');
    const alerts = screen.getAllByRole('alert');
    const texts = alerts.map((node) => node.textContent);
    expect(texts).toContain(t('quota.exhausted', { 功能: '问答' }));
    expect(texts).toContain(t('quota.exhausted', { 功能: '导出' }));
    for (const alert of alerts) {
      expect(alert.getAttribute('data-copy-key')).toBe('quota.exhausted');
      expect(alert.textContent).toContain('0 点（北京时间）');
    }
    expect(row('qa_daily')?.textContent).toContain('0 / 50 剩余');
    expect(row('export_daily')?.getAttribute('data-limit')).toBe('5');
    expect(row('export_daily')?.getAttribute('data-remaining')).toBe('0');
    expect(row('export_daily')?.textContent).toContain('0 / 5 剩余');
  });

  it('AC-15-3 导出上限 5，已用 2 显示 3/5，已用 5 显示 0/5', () => {
    const pack = (used: number) =>
      (Object.keys(LIMIT) as Key[]).map((key) => item(key, key === 'export_daily' ? used : 0));
    const view = renderWithProviders(<QuotaCard items={pack(2)} />);
    expect(document.querySelectorAll('[data-quota-row]')).toHaveLength(VISIBLE.length);
    expect(quotaRemaining(5, 2, 0)).toBe(3);
    expect(row('export_daily')?.getAttribute('data-limit')).toBe('5');
    expect(row('export_daily')?.getAttribute('data-used')).toBe('2');
    expect(row('export_daily')?.getAttribute('data-reserved')).toBe('0');
    expect(row('export_daily')?.getAttribute('data-remaining')).toBe('3');
    expect(row('export_daily')?.textContent).toContain('3 / 5 剩余');
    expect(screen.getByTestId('quota-reset').textContent).toContain('每天 0 点（北京时间）重置');
    expect(screen.getByRole('link', { name: '导出' }).getAttribute('href')).toBe(
      '/settings/export',
    );

    view.rerender(<QuotaCard items={pack(5)} />);
    expect(quotaRemaining(5, 5, 0)).toBe(0);
    expect(document.querySelectorAll('[data-quota-row]')).toHaveLength(VISIBLE.length);
    expect(row('export_daily')?.getAttribute('data-remaining')).toBe('0');
    expect(row('export_daily')?.textContent).toContain('0 / 5 剩余');
    expect(screen.getByText(t('quota.exhausted', { 功能: '导出' }))).toBeTruthy();
    expect(screen.getByRole('link', { name: '导出' }).getAttribute('href')).toBe(
      '/settings/export',
    );
    expect(screen.getByTestId('quota-reset').textContent).toContain('每天 0 点（北京时间）重置');
  });

  it('AC-16-3 跨过 Asia/Shanghai 0 点后查看，已用次数归零', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-23T15:59:59.000Z'));
    const boundary = Date.parse('2026-10-23T16:00:00.000Z');
    let gets = 0;
    server.use(
      http.get('*/api/v1/quota', () => {
        gets += 1;
        const after = Date.now() >= boundary;
        const items = (Object.keys(LIMIT) as Key[]).map((key) =>
          item(key, after ? 0 : 3, after ? 0 : 1),
        );
        return HttpResponse.json({
          date: after ? '2026-10-24' : '2026-10-23',
          reset_at: '2026-10-23T16:00:00.000Z',
          items,
        });
      }),
    );
    renderWithProviders(<QuotaCard />);
    await waitFor(() => {
      expect(row('jobprep_daily')?.getAttribute('data-used')).toBe('3');
    });
    for (const key of VISIBLE) expect(row(key)?.getAttribute('data-used')).toBe('3');
    const mounted = gets;
    expect(mounted).toBeGreaterThan(0);

    vi.setSystemTime(new Date(boundary));
    fireEvent(window, new Event('focus'));
    await waitFor(() => {
      expect(row('jobprep_daily')?.getAttribute('data-used')).toBe('0');
    });
    expect(gets).toBe(mounted + 1);
    for (const key of VISIBLE) {
      const node = row(key);
      expect(node?.getAttribute('data-used')).toBe('0');
      expect(node?.getAttribute('data-reserved')).toBe('0');
      expect(node?.textContent).toContain('已用 0');
      expect(node?.textContent).toContain(`${LIMIT[key]} / ${LIMIT[key]} 剩余`);
    }
    expect(screen.getByTestId('quota-reset').textContent).toContain('0 点（北京时间）');
    expect(screen.getByRole('link', { name: '导出' }).getAttribute('href')).toBe(
      '/settings/export',
    );
  });
});
