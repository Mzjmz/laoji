// @vitest-environment jsdom
/**
 * P03 提交加载与失败（S28 主按钮、S29）。
 * 岗位模板来自 role-templates.json，没有模板请求，所以只覆盖 POST /me/onboarding。
 * 失败不渲染空岗位卡。重试成功后 3 张实卡仍在（路由替身不卸载页面）。
 * 关联 AC-03-1 的选岗确认；服务端落库证据仍在 routes-onboarding-ac03。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { delay, http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { t } from '@/lib/i18n';
import { _resetTrack } from '@/lib/track';
import { renderWithProviders } from './render-with-providers';

const replace = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace, push: vi.fn() }),
  usePathname: () => '/onboarding',
  useSearchParams: () => new URLSearchParams(),
}));

import { OnboardingScreen } from '@/app/onboarding/_components/OnboardingScreen';

const ROLES = ['bigdata', 'data_dev', 'dw'] as const;

function failSubmit() {
  return HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'down' }, { status: 500 });
}

function expectThreeRoleCards() {
  const cards = screen.getAllByRole('checkbox');
  expect(cards).toHaveLength(3);
  expect(cards.map((card) => card.getAttribute('data-role-key'))).toEqual([...ROLES]);
  for (const card of cards) {
    expect((card.textContent ?? '').replace(/\s/g, '').length).toBeGreaterThan(0);
  }
  expect(document.querySelectorAll('ul li')).toHaveLength(3);
}

function confirmButton() {
  return screen.getByTestId('onboarding-confirm') as HTMLButtonElement;
}

function selectDw() {
  fireEvent.click(screen.getByRole('checkbox', { name: /数据仓库/ }));
}

beforeEach(() => {
  replace.mockReset();
});

afterEach(() => {
  cleanup();
  _resetTrack();
});

describe('P03 引导提交加载与失败', () => {
  it('S29 common.loading：提交进行中显示正在加载，主按钮不可用，不出现空岗位卡', async () => {
    server.use(
      http.post('*/api/v1/me/onboarding', async () => {
        await delay('infinite');
        return HttpResponse.json([]);
      }),
    );
    renderWithProviders(<OnboardingScreen />);
    expect(confirmButton().disabled).toBe(true);
    expect(document.querySelector('[data-copy-key="onboarding.need_role"]')).not.toBeNull();
    expectThreeRoleCards();

    selectDw();
    expect(confirmButton().disabled).toBe(false);
    fireEvent.click(confirmButton());

    const loading = await screen.findByTestId('onboarding-loading');
    expect(loading.getAttribute('data-copy-key')).toBe('common.loading');
    expect(loading.textContent).toBe(t('common.loading'));
    expect(confirmButton().disabled).toBe(true);
    expect((screen.getByTestId('onboarding-skip') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTestId('onboarding-load-failed')).toBeNull();
    expect(replace).not.toHaveBeenCalled();
    expectThreeRoleCards();
  });

  it('S29 common.load_failed：提交失败显示重试，主按钮保持不可用，不渲染空岗位卡', async () => {
    let posts = 0;
    server.use(
      http.post('*/api/v1/me/onboarding', () => {
        posts += 1;
        return failSubmit();
      }),
    );
    renderWithProviders(<OnboardingScreen />);
    selectDw();
    fireEvent.click(confirmButton());

    const failed = await screen.findByTestId('onboarding-load-failed');
    const copy = failed.querySelector('[data-copy-key="common.load_failed"]');
    expect(copy?.textContent).toBe(t('common.load_failed'));
    expect(within(failed).getByRole('button', { name: '重试' })).toBeTruthy();
    expect(failed.querySelector('[data-pose]')).toBeNull();
    expect(failed.querySelector('[data-role]')).toBeNull();
    expect(confirmButton().disabled).toBe(true);
    expect(document.querySelector('[data-copy-key="onboarding.need_role"]')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByTestId('onboarding-loading')).toBeNull();
    expect(replace).not.toHaveBeenCalled();
    expect(posts).toBe(1);
    expectThreeRoleCards();
  });

  it('S29 common.load_failed：重试成功后离开引导，3 张岗位卡仍在', async () => {
    let posts = 0;
    const bodies: { roles?: string[] }[] = [];
    server.use(
      http.post('*/api/v1/me/onboarding', async ({ request }) => {
        posts += 1;
        bodies.push((await request.json()) as { roles?: string[] });
        return posts === 1 ? failSubmit() : HttpResponse.json([]);
      }),
    );
    renderWithProviders(<OnboardingScreen />);
    selectDw();
    fireEvent.click(confirmButton());

    const failed = await screen.findByTestId('onboarding-load-failed');
    expect(posts).toBe(1);
    expectThreeRoleCards();
    expect(confirmButton().disabled).toBe(true);

    fireEvent.click(within(failed).getByRole('button', { name: '重试' }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/knowledge'));
    expect(posts).toBe(2);
    expect(bodies).toEqual([{ roles: ['dw'] }, { roles: ['dw'] }]);
    expect(screen.queryByTestId('onboarding-load-failed')).toBeNull();
    expect(screen.queryByTestId('onboarding-loading')).toBeNull();
    expect(confirmButton().disabled).toBe(false);
    expectThreeRoleCards();
  });
});
