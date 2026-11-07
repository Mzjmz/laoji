// @vitest-environment jsdom
import type { AnchorHTMLAttributes, ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { CardStage } from '@/components/prep/CardStage';
import { JobCardForm } from '@/components/prep/JobCardForm';
import { t } from '@/lib/i18n';
import type { PrepCard } from '@/lib/prep/types';
import { server } from '@/mocks/node';
import { renderWithProviders } from './render-with-providers';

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

const CARD = '00000000-0000-4000-8000-0000000000c5';
const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );

function serverCard(over: Partial<PrepCard> = {}): PrepCard {
  return {
    id: CARD,
    title: '数据开发',
    phase: 'done',
    analyze_status: 'ready',
    has_resume: true,
    redact_status: 'ok',
    jd_text: JD,
    j14_free_regen_used: false,
    j14_free_pending: false,
    ...over,
  };
}

const pending = serverCard({
  j14_free_pending: true,
  j14_free_regen_used: false,
  redact_status: 'ok',
  has_resume: true,
});

function fail(status: number) {
  return HttpResponse.json(
    { code: 'INTERNAL_ERROR', message: 'fail', details: {}, request_id: 't70-05' },
    { status },
  );
}

function renderStage(card: PrepCard) {
  server.use(http.get('*/api/v1/job-cards/:jobCardId', () => HttpResponse.json(card)));
  return renderWithProviders(<CardStage id={card.id!} view="analysis" pollMs={60_000} />);
}

function renderEdit(card: PrepCard) {
  renderWithProviders(
    <JobCardForm
      mode="edit"
      card={card}
      uploadEnabled
      resumes={[]}
      jobsFull={false}
      onClose={() => {}}
      onSaved={() => {}}
    />,
  );
}

async function expectJ19b() {
  const free = await screen.findByText(t('prep.resume_updated_free'));
  expect(free.closest('[data-cell]')?.getAttribute('data-cell')).toBe('J19b');
  expect(free.closest('[data-copy-key]')?.getAttribute('data-copy-key')).toBe(
    'prep.resume_updated_free',
  );
}

afterEach(() => {
  cleanup();
});

describe('无 notice 时 J19b 跟 j14_free_pending', () => {
  it('PATCH 成功且读回 pending=true 才提示，并显示 J19b', async () => {
    let reads = 0;
    server.use(
      http.patch('*/api/v1/job-cards/:jobCardId', () =>
        HttpResponse.json(serverCard({ j14_free_pending: false, redact_status: 'failed' })),
      ),
      http.get('*/api/v1/job-cards/:jobCardId', () => {
        reads += 1;
        return HttpResponse.json(pending);
      }),
    );
    renderEdit(serverCard({ redact_status: 'failed', has_resume: false, j14_free_pending: false }));
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    const toast = await screen.findByRole('status');
    expect(toast.getAttribute('data-copy-key')).toBe('prep.resume_updated_free');
    expect(toast.textContent).toBe(t('prep.resume_updated_free'));
    expect(reads).toBeGreaterThan(0);
    cleanup();
    renderStage(pending);
    await expectJ19b();
    expect(document.querySelector('[data-cell="J14"]')).toBeNull();
  });

  it('重开或刷新后仍显示 J19b', async () => {
    renderStage(pending);
    await expectJ19b();
    cleanup();
    renderStage(pending);
    await expectJ19b();
  });

  it('已用免费资格 used=true 不显示 J19b', async () => {
    renderStage(serverCard({ j14_free_pending: true, j14_free_regen_used: true }));
    await screen.findByRole('heading', { name: '岗位解析' });
    expect(document.querySelector('[data-cell="J19b"]')).toBeNull();
    expect(document.querySelector('[data-copy-key="prep.resume_updated_free"]')).toBeNull();
  });

  it('上传或 PATCH 失败不显示免费句', async () => {
    server.use(
      http.post('*/api/v1/files', () => fail(500)),
      http.patch('*/api/v1/job-cards/:jobCardId', () => fail(500)),
    );
    renderEdit(serverCard({ redact_status: 'failed', has_resume: false }));
    const input = screen.getByTestId('resume-field').querySelector('input[type="file"]');
    if (!(input instanceof HTMLInputElement)) throw new Error('missing resume input');
    const file = new File(['洗干净的简历'], 'clean.txt', { type: 'text/plain' });
    const list = {
      0: file,
      length: 1,
      item: (index: number) => (index === 0 ? file : null),
    } as unknown as FileList;
    Object.defineProperty(input, 'files', { configurable: true, value: list });
    fireEvent.change(input);
    await screen.findByText(t('common.error'));
    expect(document.querySelector('[data-copy-key="prep.resume_updated_free"]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => {
      expect(document.querySelectorAll('[data-copy-key="common.error"]').length).toBeGreaterThan(0);
    });
    expect(document.querySelector('[data-copy-key="prep.resume_updated_free"]')).toBeNull();
    cleanup();
    renderStage(serverCard({ redact_status: 'failed', has_resume: false, j14_free_pending: false }));
    const j14 = await screen.findByText(t('prep.resume_redact_failed'));
    expect(j14.closest('[data-cell]')?.getAttribute('data-cell')).toBe('J14');
    expect(document.querySelector('[data-cell="J19b"]')).toBeNull();
  });

  it('缺 j14_free_pending 与 j14_free_regen_used 按 false，不显示 J19b', async () => {
    const card = serverCard();
    delete card.j14_free_pending;
    delete card.j14_free_regen_used;
    renderStage(card);
    await screen.findByRole('heading', { name: '岗位解析' });
    expect(document.querySelector('[data-cell="J19b"]')).toBeNull();
    expect(document.querySelector('[data-cell="J14"]')).toBeNull();
  });

  it('mock notice 优先于 pending，updated_free 仍显示 J19b', async () => {
    renderStage(serverCard({ j14_free_pending: true, notice: 'updated' }));
    expect(
      (await screen.findByText(t('prep.resume_updated'))).closest('[data-cell]')?.getAttribute(
        'data-cell',
      ),
    ).toBe('J19a');
    expect(document.querySelector('[data-cell="J19b"]')).toBeNull();
    cleanup();
    renderStage(serverCard({ j14_free_pending: false, notice: 'updated_free', has_resume: true }));
    await expectJ19b();
  });
});
