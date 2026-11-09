// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { server } from '@/mocks/node';
import { authHandlers } from '@/mocks/fe-b-auth';
import { t } from '@/lib/i18n';
import { renderWithProviders } from './render-with-providers';

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));
import { LoginScreen } from '@/app/login/_components/LoginScreen';

const HINT = 'auth.local_mailbox_hint';
const NOTE = '未注册的邮箱验证后自动注册 · 验证码 10 分钟内有效';

function openDialog(localTrial?: boolean) {
  renderWithProviders(
    localTrial === undefined ? <LoginScreen /> : <LoginScreen localTrial={localTrial} />,
  );
  fireEvent.click(screen.getByTestId('terms'));
  fireEvent.click(screen.getByTestId('email-login'));
}

describe('T85-01 登录弹层本机收件箱提示', () => {
  beforeEach(() => {
    server.use(...authHandlers);
  });
  afterEach(() => {
    cleanup();
  });

  it('localTrial 为 true 时，固定说明下面显示 auth.local_mailbox_hint', () => {
    openDialog(true);
    const hint = document.querySelector(`[data-copy-key="${HINT}"]`);
    const note = screen.getByText(NOTE);
    expect(hint).not.toBeNull();
    expect(hint?.textContent).toBe(t(HINT));
    expect(t(HINT)).toBe(
      '本机试用：验证码发到本机收件箱 http://127.0.0.1:55324（桌面「老己-收验证码」），不会发到你的真实邮箱',
    );
    expect(note.compareDocumentPosition(hint as Node) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it('localTrial 为 false 时不显示这一行', () => {
    openDialog(false);
    expect(document.querySelector(`[data-copy-key="${HINT}"]`)).toBeNull();
    expect(screen.getByText(NOTE)).toBeTruthy();
    expect(screen.queryByText(t(HINT))).toBeNull();
  });

  it('不传 localTrial 时不显示这一行', () => {
    openDialog();
    expect(document.querySelector(`[data-copy-key="${HINT}"]`)).toBeNull();
    expect(screen.queryByText(t(HINT))).toBeNull();
  });
});
