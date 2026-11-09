// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { AnchorHTMLAttributes, ReactNode } from 'react';
import PrivacyPage, { metadata as privacyMeta } from '@/app/privacy/page';
import TermsPage, { metadata as termsMeta } from '@/app/terms/page';
import { LoginScreen } from '@/app/login/_components/LoginScreen';
import { LEGAL_DRAFT_LABEL } from '@/components/legal/LegalPage';
import { LegalPanel } from '@/components/settings/LegalPanel';
import { decide } from '@/components/shell/RouteGuard';
import { COPY } from '@/lib/generated/error-map';
import { ApiError } from '@/lib/errors';
import { TERMS_VERSION } from '@/lib/terms';
import { STUB } from '@/mocks/fixtures';
import { renderWithProviders } from './components/render-with-providers';

const nav = vi.hoisted(() => ({ path: '/terms' }));
vi.mock('next/navigation', () => ({
  usePathname: () => nav.path,
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: { href: string; children?: ReactNode } & AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const CROSS = /内容经去标识化后由境外 AI 服务处理/;

afterEach(() => {
  cleanup();
  nav.path = '/terms';
});

function robotsIndex(robots: unknown): boolean | undefined {
  if (!robots || typeof robots !== 'object' || !('index' in robots)) return undefined;
  return (robots as { index?: boolean }).index;
}

describe('法律草案页', () => {
  it('两页 noindex，可见草案标记、版本号、出境句和附录 F key', () => {
    render(<TermsPage />);
    const label = screen.getByText(LEGAL_DRAFT_LABEL);
    expect(LEGAL_DRAFT_LABEL).toBe('草案，待法务审定');
    expect(label.className).toContain('text-base');
    expect(label.className).not.toMatch(/sr-only|\bhidden\b/);
    expect(screen.getByText(TERMS_VERSION)).toBeTruthy();
    expect(screen.getByText(CROSS)).toBeTruthy();
    expect(screen.getByText(/【运营方所在地】/)).toBeTruthy();
    expect(screen.getByText(COPY['profile.delete_by_email']).getAttribute('data-copy-key')).toBe(
      'profile.delete_by_email',
    );
    cleanup();

    render(<PrivacyPage />);
    expect(screen.getByText(LEGAL_DRAFT_LABEL).className).toContain('text-base');
    expect(screen.getByText(TERMS_VERSION)).toBeTruthy();
    expect(screen.getByText(CROSS)).toBeTruthy();
    expect(screen.getByText(/【联系地址】/)).toBeTruthy();
    expect(screen.getByText(COPY['ppt.link_expired']).getAttribute('data-copy-key')).toBe(
      'ppt.link_expired',
    );
    expect(screen.getByText(COPY['profile.delete_by_email']).getAttribute('data-copy-key')).toBe(
      'profile.delete_by_email',
    );
    expect(robotsIndex(termsMeta.robots)).toBe(false);
    expect(robotsIndex(privacyMeta.robots)).toBe(false);
    expect(termsMeta.robots).toEqual({ index: false, follow: false });
    expect(privacyMeta.robots).toEqual({ index: false, follow: false });
  });

  it('登录页和设置页的链接在未登录时打开正文，mock 使用 TERMS_VERSION', async () => {
    const denied = new ApiError(401, { code: 'UNAUTHORIZED', message: '' });
    expect(decide('/terms', undefined, denied)).toBe('ok');
    expect(decide('/privacy', undefined, denied)).toBe('ok');
    expect(STUB.getPublicConfig?.terms_version).toBe(TERMS_VERSION);
    const res = await fetch('/api/v1/config/public');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ terms_version: TERMS_VERSION });

    renderWithProviders(<LoginScreen />);
    expect(screen.getByRole('link', { name: '《用户协议》' }).getAttribute('href')).toBe('/terms');
    expect(screen.getByRole('link', { name: '《隐私政策》' }).getAttribute('href')).toBe(
      '/privacy',
    );
    cleanup();
    render(<LegalPanel />);
    expect(screen.getByRole('link', { name: '用户协议' }).getAttribute('href')).toBe('/terms');
    expect(screen.getByRole('link', { name: '隐私政策' }).getAttribute('href')).toBe('/privacy');
  });
});
