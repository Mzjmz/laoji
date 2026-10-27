// @vitest-environment jsdom
/**
 * AC-09-5b：匹配卡上的 prep.upload_resume_cta。
 * 只测这个入口：resume_upload_enabled=true 且无简历时可点，点击打开 JobCardForm 的简历字段；
 * 开关为 false 时按钮不出现。不重复 prep-flags-ui 里简历字段的显隐。
 * 和 PRD v2.7 不一致时用 it.fails 锁住，不改产品代码。
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrepApp } from '@/components/prep/PrepApp';
import { ToastProvider, useToast } from '@/components/ui/Toast';
import { request } from '@/lib/api/client';
import { isJobCardInFlight, makeQueryClient } from '@/lib/api/hooks';
import { registerErrorSink } from '@/lib/errors';
import { t } from '@/lib/i18n';
import type { PrepCard } from '@/lib/prep/types';
import { mockPrep } from '@/mocks/fe-a-prep';

const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );
const CTA = 'prep.upload_resume_cta' as const;

vi.mock('next/navigation', () => ({
  usePathname: () => '/prep/match',
  useRouter: () => ({ replace: () => {}, push: () => {}, refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(),
  redirect: (url: string) => {
    const err = new Error('NEXT_REDIRECT');
    (err as Error & { digest: string }).digest = `NEXT_REDIRECT;replace;${url};307;`;
    throw err;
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

async function create(over: Record<string, unknown> = {}) {
  return request<PrepCard>('post', '/job-cards', {
    body: { title: '数据开发', jd_text: JD, ...over },
  });
}

async function analyze(id: string) {
  await request('post', '/job-cards/{jobCardId}/breakdown', { params: { jobCardId: id } });
  let card!: PrepCard;
  for (let i = 0; i < 12; i++) {
    card = await request<PrepCard>('get', '/job-cards/{jobCardId}', { params: { jobCardId: id } });
    if (!isJobCardInFlight(card)) return card;
  }
  return card;
}

function select(id: string) {
  sessionStorage.setItem('laoji.prep.card', id);
}

async function openMatch(over: Record<string, unknown> = {}) {
  const card = await create(over);
  await analyze(card.id!);
  select(card.id!);
  renderApp(<PrepApp view="match" pollMs={20} />);
  await screen.findByTestId('match-panel');
  return card;
}

function uploadCta() {
  return screen.queryByRole('button', { name: t(CTA) });
}

beforeEach(() => {
  sessionStorage.clear();
  mockPrep.setUploadEnabled(true);
});

afterEach(() => {
  cleanup();
  registerErrorSink({ toast: () => {}, toLogin: () => {} });
});

describe('AC-09-5b 匹配卡上传简历入口', () => {
  it('AC-09-5b resume_upload_enabled=true 且无简历（自述）时 prep.upload_resume_cta 可点击', async () => {
    await openMatch({ self_intro: '做过离线数仓和指标口径' });
    const button = await screen.findByRole('button', { name: t(CTA) });
    expect(button.getAttribute('data-testid')).toBe('upload-resume');
    expect(button.closest('[data-cell="J1"]')).toBeTruthy();
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(button.getAttribute('aria-disabled')).not.toBe('true');
    expect(button.textContent).toBe(t(CTA));
  });

  it('AC-09-5b 知识库命中且无简历时 prep.upload_resume_cta 可点击', async () => {
    mockPrep.setKbHit(true);
    await openMatch({ title: '知识库卡' });
    const button = await screen.findByRole('button', { name: t(CTA) });
    expect((await screen.findByTestId('match-score')).textContent).toContain('64/100');
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(button.textContent).toBe(t(CTA));
  });

  it('AC-09-5b 点击 prep.upload_resume_cta 打开 JobCardForm，简历字段可见', async () => {
    await openMatch({ self_intro: '做过离线数仓和指标口径' });
    fireEvent.click(await screen.findByRole('button', { name: t(CTA) }));
    const dialog = await screen.findByTestId('card-dialog');
    expect(screen.getByRole('heading', { name: '编辑岗位卡' })).toBeTruthy();
    const field = screen.getByTestId('resume-field');
    expect(dialog.contains(field)).toBe(true);
    expect(field.querySelector('select[aria-label="已有简历"]')).toBeTruthy();
    expect(field.querySelector('input[type="file"]')).toBeTruthy();
    expect(field.querySelector('[data-copy-key="prep.upload_hint"]')).toBeTruthy();
    expect(field.textContent).toContain(t('prep.upload_hint'));
    expect(field.textContent).not.toContain(t('prep.resume_upload_disabled'));
  });

  it.fails('AC-09-5b 点击 prep.upload_resume_cta 后简历字段获得焦点', async () => {
    // DEFECT: AC-09-5b 点击应打开简历字段。CardStage 只 setForm('edit')，
    // JobCardForm 没有把 Dialog initialFocusRef 指到简历字段，焦点落在岗位名输入框。
    await openMatch({ self_intro: '做过离线数仓和指标口径' });
    fireEvent.click(await screen.findByRole('button', { name: t(CTA) }));
    const field = await screen.findByTestId('resume-field');
    const active = document.activeElement;
    const where =
      active instanceof HTMLElement
        ? (active.getAttribute('aria-label') ?? active.textContent ?? active.tagName)
        : String(active);
    expect(
      active != null && field.contains(active),
      `DEFECT: 简历字段未获得焦点，当前是 ${where}`,
    ).toBe(true);
  });

  it('AC-09-5b resume_upload_enabled=false 时不显示 prep.upload_resume_cta', async () => {
    mockPrep.setUploadEnabled(false);
    await openMatch({ self_intro: '做过离线数仓和指标口径' });
    expect(await screen.findByText(t('prep.match_no_resume'))).toBeTruthy();
    await waitFor(() => {
      expect(uploadCta()).toBeNull();
      expect(screen.queryByTestId('upload-resume')).toBeNull();
    });
  });

  it('AC-09-5b resume_upload_enabled=true 但已有简历时不显示 prep.upload_resume_cta', async () => {
    const file = mockPrep.seedFile();
    await openMatch({ title: '有简历', resume_file_id: file.id });
    expect((await screen.findByTestId('match-score')).textContent).toContain('86/100');
    expect(screen.queryByText(t('prep.match_no_resume'))).toBeNull();
    expect(uploadCta()).toBeNull();
    expect(screen.queryByTestId('upload-resume')).toBeNull();
  });
});
