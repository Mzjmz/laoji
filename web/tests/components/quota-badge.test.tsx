// @vitest-environment jsdom
/**
 * QuotaBadge 的四条分支：没有该项不渲染；剩余为 0 为粉色；
 * warn80 且仍有剩余为橙色；其余为蓝色。
 * 文案是 {标签} 今日剩余 {remaining}/{limit}，data-quota 等于 key。
 * GET /quota 由 MSW 回答。不改组件。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { QUOTA_LABEL, type QuotaKey } from '@/lib/api/hooks';
import { QuotaBadge } from '@/components/ui/QuotaBadge';
import { renderWithProviders } from './render-with-providers';

type QuotaItem = {
  key: QuotaKey;
  used: number;
  reserved: number;
  limit: number;
  remaining: number;
  warn80: boolean;
};

const PINK = ['bg-pink-soft', 'text-pink-deep'] as const;
const ORANGE = ['bg-orange-soft', 'text-orange-deep'] as const;
const BLUE = ['bg-primary-soft', 'text-primary-deep'] as const;

function mockQuota(items: QuotaItem[]) {
  server.use(
    http.get('*/api/v1/quota', () =>
      HttpResponse.json({
        date: '2026-10-28',
        reset_at: '2026-10-28T16:00:00.000Z',
        items,
      }),
    ),
  );
}

function badgeText(key: QuotaKey, item: QuotaItem) {
  return `${QUOTA_LABEL[key]} 今日剩余 ${item.remaining}/${item.limit}`;
}

function expectColors(node: HTMLElement, colors: readonly string[]) {
  for (const cls of colors) expect(node.className).toContain(cls);
  for (const cls of [PINK, ORANGE, BLUE].flat()) {
    if (!colors.includes(cls)) expect(node.className).not.toContain(cls);
  }
}

afterEach(() => {
  cleanup();
});

describe('QuotaBadge', () => {
  it('没有该项时不渲染', async () => {
    // 同时挂一项有数据的徽标，确认 GET /quota 已经回来，缺的是 key 而不是加载中。
    const present: QuotaItem = {
      key: 'qa_daily',
      used: 10,
      reserved: 0,
      limit: 50,
      remaining: 40,
      warn80: false,
    };
    mockQuota([present]);
    renderWithProviders(
      <>
        <QuotaBadge quotaKey="qa_daily" />
        <QuotaBadge quotaKey="questions_daily" />
      </>,
    );
    const node = await screen.findByText(badgeText('qa_daily', present));
    expect(node.getAttribute('data-quota')).toBe('qa_daily');
    expect(document.querySelector('[data-quota="questions_daily"]')).toBeNull();
    expect(screen.queryByText(/押题/)).toBeNull();
  });

  it('remaining=0 时带粉色类名', async () => {
    // 剩余为 0 先于 warn80，所以 warn80 仍为 true 时也是粉色。
    const item: QuotaItem = {
      key: 'ppt_daily',
      used: 3,
      reserved: 0,
      limit: 3,
      remaining: 0,
      warn80: true,
    };
    mockQuota([item]);
    renderWithProviders(<QuotaBadge quotaKey="ppt_daily" />);
    const node = await screen.findByText(badgeText('ppt_daily', item));
    expect(node.getAttribute('data-quota')).toBe('ppt_daily');
    expect(node.textContent).toBe('PPT 生成 今日剩余 0/3');
    expectColors(node, PINK);
  });

  it('warn80=true 时带橙色类名', async () => {
    const item: QuotaItem = {
      key: 'organize_daily',
      used: 24,
      reserved: 0,
      limit: 30,
      remaining: 6,
      warn80: true,
    };
    mockQuota([item]);
    renderWithProviders(<QuotaBadge quotaKey="organize_daily" />);
    const node = await screen.findByText(badgeText('organize_daily', item));
    expect(node.getAttribute('data-quota')).toBe('organize_daily');
    expect(node.textContent).toBe('AI 整理 今日剩余 6/30');
    expectColors(node, ORANGE);
  });

  it('其余带蓝色类名', async () => {
    const item: QuotaItem = {
      key: 'jobprep_daily',
      used: 1,
      reserved: 0,
      limit: 10,
      remaining: 9,
      warn80: false,
    };
    mockQuota([item]);
    renderWithProviders(<QuotaBadge quotaKey="jobprep_daily" />);
    const node = await screen.findByText(badgeText('jobprep_daily', item));
    expect(node.getAttribute('data-quota')).toBe('jobprep_daily');
    expect(node.textContent).toBe('岗位解析 今日剩余 9/10');
    expectColors(node, BLUE);
  });
});
