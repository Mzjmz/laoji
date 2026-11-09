// @vitest-environment jsdom
import { cleanup, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import AboutPage from '@/app/settings/about/page';
import { AboutPanel } from '@/components/settings/AboutPanel';
import SettingsAccountPage from '@/app/settings/page';
import SettingsLayout from '@/app/settings/layout';
import LegalPage from '@/app/settings/legal/page';
import { SUPPORT_EMAIL } from '@/lib/support';
import { APP_VERSION } from '@/lib/track';
import { renderWithProviders } from './components/render-with-providers';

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
vi.mock('next/navigation', () => ({
  usePathname: () => '/settings/legal',
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
}));

describe('P14 协议与隐私、关于老己', () => {
  it('协议与隐私链接到 /terms 与 /privacy', () => {
    renderWithProviders(<LegalPage />);
    expect(screen.getByRole('link', { name: '用户协议' }).getAttribute('href')).toBe('/terms');
    expect(screen.getByRole('link', { name: '隐私政策' }).getAttribute('href')).toBe('/privacy');
    expect(screen.getByText('协议文本待法务提供（占位）')).toBeTruthy();
  });

  it('关于老己展示版本号与客服邮箱', () => {
    renderWithProviders(<AboutPage />);
    const text = document.body.textContent ?? '';
    expect(text).toContain('老己');
    expect(text).toContain('遇见自己，爱你老己');
    expect(text).toContain('一期封闭测试');
    expect(text).toContain(`版本 ${APP_VERSION}`);
    expect(text).toContain('AI 回答和面试点评仅供参考，请对照引用来源');
    expect(text).not.toContain('EMBEDDING_PROVIDER=mock');
    expect(text).not.toContain(
      '试用模式：检索使用模拟向量，只能按关键词找到条目，不是真实语义检索。',
    );
    expect(SUPPORT_EMAIL).toBe('mzpppplz@163.com');
    expect(screen.getByRole('link', { name: SUPPORT_EMAIL }).getAttribute('href')).toBe(
      `mailto:${SUPPORT_EMAIL}`,
    );
  });

  it('桥接试用打开时关于页用 about.embedding_mock 说明，变量名只作小字', () => {
    renderWithProviders(<AboutPanel embeddingMock />);
    const note = screen.getByTestId('about-embedding-mock');
    expect(note.textContent).toContain(
      '试用模式：检索使用模拟向量，只能按关键词找到条目，不是真实语义检索。',
    );
    const provider = screen.getByTestId('about-embedding-provider');
    expect(provider.textContent).toBe('EMBEDDING_PROVIDER=mock');
    expect(provider.className).toContain('text-xs');
    expect(note.contains(provider)).toBe(true);
    const naked = [...document.querySelectorAll('p')].filter(
      (node) => node.textContent === 'EMBEDDING_PROVIDER=mock',
    );
    expect(naked).toHaveLength(0);
  });

  it('设置子导航包含协议与隐私和关于老己', () => {
    renderWithProviders(
      <SettingsLayout>
        <LegalPage />
      </SettingsLayout>,
    );
    expect(screen.getByRole('link', { name: '协议与隐私' }).getAttribute('href')).toBe(
      '/settings/legal',
    );
    expect(screen.getByRole('link', { name: '关于老己' }).getAttribute('href')).toBe(
      '/settings/about',
    );
  });

  it('账号、协议与关于各只有一个外壳', () => {
    for (const page of [
      <SettingsAccountPage key="account" />,
      <LegalPage key="legal" />,
      <AboutPage key="about" />,
    ]) {
      cleanup();
      renderWithProviders(<SettingsLayout>{page}</SettingsLayout>);
      expect(screen.getAllByRole('main')).toHaveLength(1);
    }
  });
});
