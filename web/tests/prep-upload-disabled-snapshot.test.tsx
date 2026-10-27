// @vitest-environment jsdom
/**
 * AC-09-48（前端 mock）。
 * 岗位卡 A 已有 resume_snapshot。把 resume_upload_enabled 改为 false 之后：
 * 在 A 上重新生成并查看匹配，仍用这份快照（basis=resume），不报错；
 * 新的简历上传返回 403 RESUME_UPLOAD_DISABLED，页面显示 prep.resume_upload_disabled。
 * 服务端按快照文本计分由 BE8-3 覆盖。本文件只锁前端 mock 与页面。
 * mock 若拒绝重新生成或把 basis 改成非 resume，改用 it.fails 并在断言旁写 DEFECT，不改产品代码。
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrepApp } from '@/components/prep/PrepApp';
import { ToastProvider, useToast } from '@/components/ui/Toast';
import { rawFetch, request } from '@/lib/api/client';
import { isJobCardInFlight, makeQueryClient } from '@/lib/api/hooks';
import { ApiError, handleApiError, registerErrorSink, resolveError } from '@/lib/errors';
import { t } from '@/lib/i18n';
import type { PrepCard } from '@/lib/prep/types';
import { mockPrep } from '@/mocks/fe-a-prep';

const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );
const RESUME = '熟悉 Hive SQL 与 Spark 离线开发，做过指标口径治理。';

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

/** 上传开启时建卡 A，把脱敏文本复制进本卡快照。 */
async function cardWithSnapshot() {
  const file = mockPrep.seedFile({ filename: 'cv.txt', text: RESUME });
  const card = await request<PrepCard>('post', '/job-cards', {
    body: { title: '卡A', jd_text: JD, resume_file_id: file.id },
  });
  expect(card.has_resume).toBe(true);
  expect(mockPrep.snapshot(card.id!)).toBe(RESUME);
  return card;
}

async function poll(id: string) {
  let card!: PrepCard;
  for (let i = 0; i < 12; i++) {
    card = await request<PrepCard>('get', '/job-cards/{jobCardId}', { params: { jobCardId: id } });
    if (!isJobCardInFlight(card)) return card;
  }
  return card;
}

function resumeUpload() {
  const fd = new FormData();
  fd.set('purpose', 'resume');
  fd.set('file', new File([RESUME], 'new.txt', { type: 'text/plain' }));
  return request('post', '/files', { body: fd });
}

beforeEach(() => {
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  registerErrorSink({ toast: () => {}, toLogin: () => {} });
});

describe('AC-09-48 关闭简历上传后已有快照仍可重新生成', () => {
  it('AC-09-48 卡 A 已有快照，关闭上传后重新生成匹配 basis=resume 且不报错', async () => {
    const card = await cardWithSnapshot();
    const first = await request<PrepCard>('post', '/job-cards/{jobCardId}/breakdown', {
      params: { jobCardId: card.id! },
    });
    expect(first.analyze_status).toBe('generating');
    const ready = await poll(card.id!);
    expect(ready).toMatchObject({
      analyze_status: 'ready',
      phase: 'done',
      last_error: null,
      match_basis: 'resume',
      match: { basis: 'resume', score: 86, confidence: 'normal' },
    });

    mockPrep.setUploadEnabled(false);
    const cfg = await request<{ resume_upload_enabled?: boolean }>('get', '/config/public');
    expect(cfg.resume_upload_enabled).toBe(false);

    const res = await rawFetch('post', '/job-cards/{jobCardId}/breakdown', {
      params: { jobCardId: card.id! },
    });
    expect(res.status).toBe(202);
    const started = (await res.json()) as PrepCard;
    expect(started.last_error ?? null).toBeNull();
    expect(started).not.toHaveProperty('code');

    const again = await poll(card.id!);
    expect(again).toMatchObject({
      analyze_status: 'ready',
      phase: 'done',
      last_error: null,
      has_resume: true,
      match_basis: 'resume',
      match: { basis: 'resume', score: 86, confidence: 'normal' },
    });
    expect(
      again.match?.skills?.every((skill) => skill.evidence?.every((ev) => ev.type === 'resume')),
    ).toBe(true);
    expect(mockPrep.snapshot(card.id!)).toBe(RESUME);
    expect(
      mockPrep
        .events()
        .filter((ev) => ev.name === 'skill_match_done')
        .map((ev) => ev.props.basis),
    ).toEqual(['resume', 'resume']);
  });

  it('AC-09-48 关闭上传后在匹配页重新生成，仍显示简历匹配且无错误', async () => {
    const card = await cardWithSnapshot();
    await request('post', '/job-cards/{jobCardId}/breakdown', { params: { jobCardId: card.id! } });
    const ready = await poll(card.id!);
    expect(ready.match?.basis).toBe('resume');
    mockPrep.setUploadEnabled(false);
    sessionStorage.setItem('laoji.prep.card', card.id!);

    renderApp(<PrepApp view="match" pollMs={20} />);
    expect((await screen.findByTestId('match-score')).textContent).toContain('86/100');
    expect(screen.getByTestId('skills').textContent).toContain('简历');
    expect(screen.queryByText(t('prep.match_no_resume'))).toBeNull();
    expect(screen.queryByTestId('inline-error')).toBeNull();

    fireEvent.click(screen.getByTestId('generate'));
    await waitFor(
      () => {
        expect(mockPrep.quota()).toMatchObject({ used: 2, reserved: 0 });
        expect((screen.getByTestId('generate') as HTMLButtonElement).disabled).toBe(false);
      },
      { timeout: 4000 },
    );

    expect(screen.getByTestId('match-score').textContent).toContain('86/100');
    expect(screen.getByTestId('skills').textContent).toContain('简历');
    expect(screen.getByTestId('generate').textContent).toContain('重新生成');
    expect(screen.queryByTestId('inline-error')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText(t('prep.resume_upload_disabled'))).toBeNull();
    expect(document.querySelector('[data-copy-key="prep.resume_upload_disabled"]')).toBeNull();
    expect(mockPrep.snapshot(card.id!)).toBe(RESUME);
  });

  it('AC-09-48 关闭上传后新上传简历返回 403 RESUME_UPLOAD_DISABLED 并显示 prep.resume_upload_disabled', async () => {
    const card = await cardWithSnapshot();
    mockPrep.setUploadEnabled(false);
    sessionStorage.setItem('laoji.prep.card', card.id!);
    renderApp(<PrepApp view="match" pollMs={20} />);

    fireEvent.click(await screen.findByTestId('new-card'));
    const line = await screen.findByText(t('prep.resume_upload_disabled'));
    expect(line.getAttribute('data-copy-key')).toBe('prep.resume_upload_disabled');
    expect(line.getAttribute('data-cell')).toBe('J26');
    expect(screen.getByTestId('resume-field').querySelector('input[type="file"]')).toBeNull();

    const denied = await resumeUpload().catch((e: unknown) => e);
    expect(denied).toBeInstanceOf(ApiError);
    expect(denied).toMatchObject({ status: 403, code: 'RESUME_UPLOAD_DISABLED' });
    expect(resolveError(denied as ApiError, 'prep')).toMatchObject({
      key: 'prep.resume_upload_disabled',
      text: t('prep.resume_upload_disabled'),
      cell: 'J26',
    });
    handleApiError(denied, 'prep');
    const toast = await screen.findByRole('status');
    expect(toast.textContent).toBe(t('prep.resume_upload_disabled'));
    expect(toast.getAttribute('data-copy-key')).toBe('prep.resume_upload_disabled');
    expect(mockPrep.snapshot(card.id!)).toBe(RESUME);
    expect(mockPrep.file(card.resume_file_id!)?.resume_text_redacted).toBe(RESUME);
  });
});
