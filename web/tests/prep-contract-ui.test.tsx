// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, type ReactElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PrepApp } from '@/components/prep/PrepApp';
import { ToastProvider, useToast } from '@/components/ui/Toast';
import { makeQueryClient } from '@/lib/api/hooks';
import { registerErrorSink } from '@/lib/errors';
import { t } from '@/lib/i18n';
import { limitsFrom } from '@/lib/prep/limits';
import { resumeLibrary } from '@/lib/prep/resumes';
import { mockPrep } from '@/mocks/fe-a-prep';

vi.mock('next/navigation', () => ({
  usePathname: () => '/prep',
  useRouter: () => ({ replace: () => {}, push: () => {}, refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(),
  redirect: (url: string) => {
    throw new Error(url);
  },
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
      registerErrorSink({
        toast: (text, key) => toast(text, key),
        toLogin: () => {},
      });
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

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  registerErrorSink({ toast: () => {}, toLogin: () => {} });
});

describe('裁定在页面上的表现', () => {
  it('岗位卡上限读配置整数，满了就不能新建', async () => {
    mockPrep.setJobCardsMax(2);
    mockPrep.seedCount(2);
    renderApp(<PrepApp pollMs={20} />);
    expect(
      limitsFrom({
        job_cards_max: 2,
        resume_files_max: 4,
        wechat_login_enabled: false,
        terms_version: 'v1',
      }),
    ).toEqual({
      jobCardsMax: 2,
      resumeFilesMax: 4,
    });
    const button = await screen.findByTestId('new-card');
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(true));
    expect(screen.getByText(t('prep.job_cards_full'))).toBeTruthy();
  });

  it('409 reason=redacting 时显示脱敏中', async () => {
    const card = mockPrep.seed({ title: '脱敏卡' });
    sessionStorage.setItem('laoji.prep.card', card.id!);
    mockPrep.setScenario('redacting');
    renderApp(<PrepApp pollMs={20} />);
    fireEvent.click(await screen.findByTestId('generate'));
    const line = await screen.findByText(t('prep.resume_pending'));
    expect(line.closest('[data-cell="J17"]')).toBeTruthy();
    expect((screen.getByTestId('generate') as HTMLButtonElement).disabled).toBe(true);
  });

  it('简历份数达到 resume_files_max 后上传区不可再传', async () => {
    mockPrep.setResumeFilesMax(1);
    resumeLibrary.note({ id: 'file-1', filename: '已有.pdf', purpose: 'resume' });
    renderApp(<PrepApp pollMs={20} />);
    fireEvent.click(await screen.findByTestId('empty-new'));
    expect(await screen.findByTestId('resume-cap')).toBeTruthy();
    expect(screen.getByText('已有.pdf')).toBeTruthy();
    const input = screen.getByTestId('resume-field').querySelector('input[type="file"]');
    expect(input?.closest('[aria-disabled="true"]')).toBeTruthy();
  });
});
