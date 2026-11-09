// @vitest-environment jsdom
/**
 * T85-02：bridge 试用提示条。true 显示，false 不显示。
 * 关闭写入 sessionStorage，同一会话里重新挂载（刷新）不再出现。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { t } from '@/lib/i18n';
import { renderWithProviders } from './render-with-providers';
import { TRIAL_BRIDGE_NOTICE_KEY, TrialBridgeProvider } from '@/components/shell/trial-bridge';

vi.mock('next/navigation', () => ({
  usePathname: () => '/knowledge',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: () => undefined }),
  useSearchParams: () => new URLSearchParams(),
}));

import { AppShell } from '@/components/shell/AppShell';

function renderShell(trialBridge?: boolean) {
  const shell = (
    <AppShell showAccount={false}>
      <p>主区</p>
    </AppShell>
  );
  renderWithProviders(
    trialBridge === undefined ? (
      shell
    ) : (
      <TrialBridgeProvider value={trialBridge}>{shell}</TrialBridgeProvider>
    ),
  );
}

describe('T85-02 bridge 试用提示条', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });
  afterEach(() => {
    cleanup();
    sessionStorage.clear();
  });

  it('trialBridge 为 true 时，外壳顶部显示 trial.bridge_notice', () => {
    renderShell(true);
    const notice = screen.getByTestId('trial-bridge-notice');
    expect(notice.textContent).toContain(t('trial.bridge_notice'));
    expect(t('trial.bridge_notice')).toBe(
      '试用模式：每一步 AI 由本机 Grok Build 处理，可能要几分钟。请等它完成，不要重复提交。',
    );
    const header = screen.getByRole('banner');
    expect(notice.compareDocumentPosition(header) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it('trialBridge 为 false 时不显示', () => {
    renderShell(false);
    expect(screen.queryByTestId('trial-bridge-notice')).toBeNull();
    expect(screen.queryByText(t('trial.bridge_notice'))).toBeNull();
  });

  it('不传 trialBridge 时不显示', () => {
    renderShell();
    expect(screen.queryByTestId('trial-bridge-notice')).toBeNull();
  });

  it('关闭后刷新页面，本会话内不再出现', () => {
    renderShell(true);
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(screen.queryByTestId('trial-bridge-notice')).toBeNull();
    expect(sessionStorage.getItem(TRIAL_BRIDGE_NOTICE_KEY)).toBe('1');
    expect(localStorage.getItem(TRIAL_BRIDGE_NOTICE_KEY)).toBeNull();

    cleanup();
    renderShell(true);
    expect(screen.queryByTestId('trial-bridge-notice')).toBeNull();
    expect(screen.queryByText(t('trial.bridge_notice'))).toBeNull();
  });
});
