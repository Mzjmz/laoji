// @vitest-environment jsdom
/**
 * AC-15-3。额度卡 GET /quota 的加载与失败。
 * 加载中和失败都不渲染剩余/上限，避免假的 0 / 0。
 * 六项：五行用量加上「导出」链接。export_daily 不进 data-quota-row，与设置页额度卡既有用例一致。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { delay, http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { t } from '@/lib/i18n';
import { QuotaCard, quotaRemaining } from '@/components/settings/QuotaCard';
import { renderWithProviders } from './render-with-providers';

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
] as const satisfies readonly Key[];

const LABELS: Record<Key, string> = {
  qa_daily: '问答',
  organize_daily: 'AI 整理',
  jobprep_daily: '岗位解析',
  questions_daily: '押题',
  ppt_daily: 'PPT 生成',
  export_daily: '导出',
};

type Item = {
  key: Key;
  used: number;
  reserved: number;
  limit: number;
  remaining: number;
  warn80: boolean;
};

function item(key: Key, used: number, reserved = 0): Item {
  const limit = LIMIT[key];
  return {
    key,
    used,
    reserved,
    limit,
    remaining: quotaRemaining(limit, used, reserved),
    warn80: false,
  };
}

const SIX: Item[] = [
  item('qa_daily', 12, 3),
  item('organize_daily', 6, 2),
  item('jobprep_daily', 2, 1),
  item('questions_daily', 1, 0),
  item('ppt_daily', 1, 0),
  item('export_daily', 1, 0),
];

function quotaOk() {
  return HttpResponse.json({
    date: '2026-10-28',
    reset_at: '2026-10-28T16:00:00.000Z',
    items: SIX,
  });
}

function failQuota() {
  return HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'down' }, { status: 500 });
}

function card() {
  return screen.getByRole('region', { name: '今日剩余额度' });
}

/** 失败和加载中都没有用量行，正文里也不出现假的 0 / 0。 */
function expectNoFakeZero() {
  const node = card();
  expect(node.textContent ?? '').not.toContain('0 / 0');
  expect(node.querySelector('[data-quota-row]')).toBeNull();
}

afterEach(() => {
  cleanup();
});

describe('额度卡加载与失败', () => {
  it('AC-15-3 额度加载中显示 common.loading 骨架，不出现 0 / 0', async () => {
    server.use(
      http.get('*/api/v1/quota', async () => {
        await delay('infinite');
        return quotaOk();
      }),
    );
    renderWithProviders(<QuotaCard />);
    const skeleton = await screen.findByTestId('quota-skeleton');
    const copy = skeleton.querySelector('[data-copy-key="common.loading"]');
    expect(copy?.textContent).toBe(t('common.loading'));
    expect(skeleton.querySelectorAll('[aria-hidden="true"]')).toHaveLength(VISIBLE.length);
    expectNoFakeZero();
    expect(screen.queryByTestId('quota-load-failed')).toBeNull();
  });

  it('AC-15-3 GET /quota 失败显示 common.load_failed，不出现 0 / 0', async () => {
    server.use(http.get('*/api/v1/quota', () => failQuota()));
    renderWithProviders(<QuotaCard />);
    const failed = await screen.findByTestId('quota-load-failed');
    const copy = failed.querySelector('[data-copy-key="common.load_failed"]');
    expect(copy?.textContent).toBe(t('common.load_failed'));
    expect(within(failed).getByRole('button', { name: '重试' })).toBeTruthy();
    expectNoFakeZero();
    expect(screen.queryByTestId('quota-skeleton')).toBeNull();
  });

  it('AC-15-3 重试成功后六项额度显示剩余/上限', async () => {
    let gets = 0;
    server.use(
      http.get('*/api/v1/quota', () => {
        gets += 1;
        return gets === 1 ? failQuota() : quotaOk();
      }),
    );
    renderWithProviders(<QuotaCard />);
    const failed = await screen.findByTestId('quota-load-failed');
    expect(gets).toBe(1);
    expectNoFakeZero();

    fireEvent.click(within(failed).getByRole('button', { name: '重试' }));
    await screen.findByText('35 / 50 剩余');
    expect(gets).toBe(2);

    const node = card();
    expect(SIX).toHaveLength(6);
    for (const key of Object.keys(LABELS) as Key[]) {
      expect(node.textContent).toContain(LABELS[key]);
    }
    expect(node.querySelectorAll('[data-quota-row]')).toHaveLength(VISIBLE.length);
    for (const key of VISIBLE) {
      const row = node.querySelector(`[data-quota-row="${key}"]`);
      const source = SIX.find((entry) => entry.key === key)!;
      expect(row).not.toBeNull();
      expect(row!.getAttribute('data-remaining')).toBe(String(source.remaining));
      expect(row!.getAttribute('data-limit')).toBe(String(source.limit));
      expect(row!.textContent).toContain(`${source.remaining} / ${source.limit} 剩余`);
      expect(source.limit).toBeGreaterThan(0);
    }
    expect(node.querySelector('[data-quota-row="export_daily"]')).toBeNull();
    expect(within(node).getByRole('link', { name: '导出' }).getAttribute('href')).toBe(
      '/settings/export',
    );
    expect(node.textContent ?? '').not.toContain('0 / 0');
    expect(screen.queryByTestId('quota-load-failed')).toBeNull();
    expect(screen.queryByTestId('quota-skeleton')).toBeNull();
  });

  it('传入 items 时 GET /quota 失败仍显示用量，不改成加载失败', async () => {
    let gets = 0;
    server.use(
      http.get('*/api/v1/quota', () => {
        gets += 1;
        return failQuota();
      }),
    );
    renderWithProviders(<QuotaCard items={SIX} />);
    expect(screen.getByText(`${quotaRemaining(50, 12, 3)} / 50 剩余`)).toBeTruthy();
    await waitFor(() => expect(gets).toBe(1));
    expect(screen.queryByTestId('quota-load-failed')).toBeNull();
    expect(card().querySelectorAll('[data-quota-row]')).toHaveLength(VISIBLE.length);
    expect(card().textContent ?? '').not.toContain('0 / 0');
  });
});
