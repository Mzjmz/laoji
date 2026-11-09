// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import { useState, type AnchorHTMLAttributes, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import HelpPage from '@/app/help/page';
import HelpLayout from '@/app/help/layout';
import ResumePrivacyHelpPage from '@/app/help/resume-privacy/page';
import { ResumePrivacyView } from '@/components/help/ResumePrivacyView';
import { JobCardForm } from '@/components/prep/JobCardForm';
import { LegalPanel } from '@/components/settings/LegalPanel';
import { decide, PUBLIC_ROUTES } from '@/components/shell/RouteGuard';
import {
  parseResumePrivacyMarkdown,
  RESUME_PRIVACY_MARKDOWN,
  resumePrivacyBlocks,
} from '@/content/help/resume-privacy';
import { LoginScreen } from '@/app/login/_components/LoginScreen';
import { COPY } from '@/lib/generated/error-map';
import { ApiError } from '@/lib/errors';
import { SUPPORT_EMAIL } from '@/lib/support';
import { renderWithProviders } from './components/render-with-providers';

const nav = vi.hoisted(() => ({ path: '/help' }));

vi.mock('next/navigation', () => ({
  usePathname: () => nav.path,
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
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

afterEach(() => {
  cleanup();
  nav.path = '/help';
});

function visibleBlocks(): string[] {
  const article = screen.getByRole('article');
  return [...article.querySelectorAll('h1, h2, p')].map((node) => node.textContent ?? '');
}

function panelText(): string {
  const view = render(<LegalPanel />);
  const text = view.container.textContent ?? '';
  view.unmount();
  return text;
}

describe('AC-16-9 简历隐私帮助页', () => {
  it('AC-16-9 上传弹窗「了解更多」和登录页「帮助」都进入 /help', () => {
    renderWithProviders(
      <JobCardForm
        mode="create"
        uploadEnabled={false}
        resumes={[]}
        jobsFull={false}
        onClose={() => {}}
        onSaved={() => {}}
      />,
    );
    expect(screen.getByRole('link', { name: '了解更多' }).getAttribute('href')).toBe('/help');
    cleanup();
    renderWithProviders(<LoginScreen />);
    expect(screen.getByRole('link', { name: '帮助' }).getAttribute('href')).toBe('/help');
  });

  it('AC-16-9 六个问题标题齐全，正文与运营稿逐字一致', () => {
    const doc = parseResumePrivacyMarkdown(RESUME_PRIVACY_MARKDOWN);
    const rebuilt =
      [
        `# ${doc.title}`,
        ...doc.qa.map((item) => `**${item.question}**\n${item.answer}`),
        doc.more,
      ].join('\n\n') + '\n';
    expect(rebuilt).toBe(RESUME_PRIVACY_MARKDOWN);
    expect(doc.qa).toHaveLength(6);

    for (const page of [<HelpPage key="help" />, <ResumePrivacyHelpPage key="privacy" />]) {
      cleanup();
      render(page);
      expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(6);
      expect(visibleBlocks()).toEqual(resumePrivacyBlocks(doc));
      const main = screen.getByRole('main');
      expect(main.className).toContain('w-full');
      expect(main.className).toContain('min-w-0');
      expect(main.className).not.toMatch(/\bw-\[|\bmin-w-\[/);
    }
  });

  it('AC-16-9 24 小时、30 天、7 天和客服邮箱与 LegalPanel 口径逐字一致', () => {
    render(<ResumePrivacyHelpPage />);
    const help = screen.getByRole('main').textContent ?? '';
    const panel = panelText();
    const pptDone = fs.readFileSync(
      path.resolve(__dirname, '../src/components/ppt/PptDonePage.tsx'),
      'utf8',
    );
    const corpus = [
      panel,
      COPY['prep.upload_hint'],
      COPY['ppt.link_expired'],
      COPY['profile.delete_by_email'],
      pptDone,
      SUPPORT_EMAIL,
    ].join('\n');

    const hour = corpus.match(/24 小时/)?.[0];
    const days30 = corpus.match(/30 天/)?.[0];
    const days7 = corpus.match(/7 天/)?.[0];
    const email = corpus.match(/mzpppplz@163\.com/)?.[0];
    expect(hour).toBe('24 小时');
    expect(days30).toBe('30 天');
    expect(days7).toBe('7 天');
    expect(email).toBe('mzpppplz@163.com');
    expect(help).toContain(hour);
    expect(help).toContain(days30);
    expect(help).toContain(days7);
    expect(help).toContain(email);
    expect(help).toContain(COPY['ppt.link_expired']);
    expect(COPY['prep.upload_hint']).toContain('去除个人信息后立即删除原文件');
    expect(help).toContain('去除个人信息后立即删除原文件');
    expect(pptDone).toContain('文件保留 30 天');
    expect(help).toContain('文件保留 30 天');

    for (const hit of panel.match(/24\s*小时/g) ?? []) expect(hit).toBe('24 小时');
    for (const hit of panel.match(/30\s*天/g) ?? []) expect(hit).toBe('30 天');
    for (const hit of panel.match(/7\s*天/g) ?? []) expect(hit).toBe('7 天');
    for (const hit of panel.match(/[\w.+-]+@[\w.-]+/g) ?? []) expect(hit).toBe(SUPPORT_EMAIL);
  });

  it('AC-16-9 未登录可以打开 /help 和 /help/resume-privacy', () => {
    expect(PUBLIC_ROUTES).toEqual(['/login', '/help', '/terms', '/privacy']);
    const denied = new ApiError(401, { code: 'UNAUTHORIZED', message: '' });
    expect(decide('/help', undefined, denied)).toBe('ok');
    expect(decide('/help/resume-privacy', undefined, denied)).toBe('ok');

    nav.path = '/help';
    renderWithProviders(
      <HelpLayout>
        <HelpPage />
      </HelpLayout>,
    );
    expect(screen.getByRole('heading', { level: 1, name: '简历隐私怎么处理' })).toBeTruthy();
    cleanup();

    nav.path = '/help/resume-privacy';
    renderWithProviders(
      <HelpLayout>
        <ResumePrivacyHelpPage />
      </HelpLayout>,
    );
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(6);
  });

  it('AC-16-9 加载中和加载失败使用 common.loading 与 common.load_failed', () => {
    render(<ResumePrivacyView status="loading" />);
    const loading = screen.getByText(COPY['common.loading']);
    expect(loading.getAttribute('data-copy-key')).toBe('common.loading');
    expect(screen.queryByRole('heading')).toBeNull();
    cleanup();

    function Failed() {
      const [status, setStatus] = useState<'error' | 'ready'>('error');
      return <ResumePrivacyView status={status} onRetry={() => setStatus('ready')} />;
    }
    render(<Failed />);
    const retry = screen.getByRole('button', { name: COPY['common.load_failed'] });
    expect(retry.getAttribute('data-copy-key')).toBe('common.load_failed');
    fireEvent.click(retry);
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(6);
  });
});
