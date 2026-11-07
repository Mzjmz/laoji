// @vitest-environment jsdom
/**
 * AC-09-41：用户自己重传简历成功后，直接弹出 prep.resume_updated。
 * 有 MSW notice 时，J14 后的免费文案仍走原来的 notice，这次上传不弹。
 * 没有 notice 且 redact_status=failed 时，成功换上后弹 prep.resume_updated_free，
 * CardStage 在 flag 仍为 false、简历恢复可用后显示 J19b。
 * jsdom 的 File 会被收成 filename="blob"，发出前按原文件名重写 multipart。
 */
import { File as NodeFile } from 'node:buffer';
import type { AnchorHTMLAttributes, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import type { components } from '@/api/generated/schema';
import { CardStage } from '@/components/prep/CardStage';
import { JobCardForm } from '@/components/prep/JobCardForm';
import { ToastProvider } from '@/components/ui/Toast';
import { request } from '@/lib/api/client';
import { isJobCardInFlight, makeQueryClient, qk } from '@/lib/api/hooks';
import { t } from '@/lib/i18n';
import { resetJ14Recovery } from '@/lib/prep/j14-reupload';
import type { PrepCard } from '@/lib/prep/types';
import { mockPrep } from '@/mocks/fe-a-prep';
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

type UploadFile = components['schemas']['UploadFile'];

const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );

const DomFile = globalThis.File;
const bytesByName = new Map<string, Uint8Array>();
const calls: string[] = [];
let restoreFetch = () => {};

function watchRequest({ request: req }: { request: Request }) {
  const url = new URL(req.url);
  calls.push(`${req.method} ${url.pathname}`);
}

function filePart(value: FormDataEntryValue | null): File | null {
  if (!value || typeof value === 'string') return null;
  if (typeof value.name !== 'string' || !value.name) return null;
  return value;
}

function encodeResume(file: File, fields: [string, string][], bytes: Uint8Array) {
  const boundary = `----reupload${Math.random().toString(16).slice(2)}`;
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [
    enc.encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type || 'application/octet-stream'}\r\n\r\n`,
    ),
    bytes,
  ];
  for (const [key, field] of fields) {
    chunks.push(
      enc.encode(
        `\r\n--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${field}`,
      ),
    );
  }
  chunks.push(enc.encode(`\r\n--${boundary}--\r\n`));
  const body = new Uint8Array(chunks.reduce((n, chunk) => n + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.length;
  }
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

function bridgeResumeUpload() {
  const real = globalThis.fetch;
  const wrapped: typeof fetch = async (input, init) => {
    const body = init?.body;
    if (!(body instanceof FormData)) return real(input, init);
    const file = filePart(body.get('file'));
    if (!file) return real(input, init);
    const fields: [string, string][] = [];
    for (const key of ['purpose', 'job_card_id']) {
      const field = body.get(key);
      if (typeof field === 'string') fields.push([key, field]);
    }
    const built = encodeResume(file, fields, bytesByName.get(file.name) ?? new Uint8Array());
    const headers = new Headers(init?.headers);
    headers.set('content-type', built.contentType);
    return real(input, { ...init, headers, body: built.body });
  };
  globalThis.fetch = wrapped;
  return () => {
    globalThis.fetch = real;
  };
}

async function getCard(id: string) {
  return request<PrepCard>('get', '/job-cards/{jobCardId}', { params: { jobCardId: id } });
}

async function poll(id: string) {
  let card!: PrepCard;
  for (let i = 0; i < 12; i++) {
    card = await getCard(id);
    if (!isJobCardInFlight(card)) return card;
  }
  return card;
}

/** 已解析完的岗位卡，配额已结算 1 次。 */
async function readyCard() {
  const fd = new FormData();
  fd.set('purpose', 'resume');
  const file = new DomFile(['第一份简历'], 'first.txt', { type: 'text/plain' });
  bytesByName.set('first.txt', new TextEncoder().encode('第一份简历'));
  fd.set('file', file);
  const first = await request<UploadFile>('post', '/files', { body: fd });
  const created = await request<PrepCard>('post', '/job-cards', {
    body: { title: '数据开发', jd_text: JD, resume_file_id: first.id },
  });
  if (!created.id) throw new Error('missing card id');
  await request('post', '/job-cards/{jobCardId}/breakdown', {
    params: { jobCardId: created.id },
  });
  const card = await poll(created.id);
  if (card.analyze_status !== 'ready')
    throw new Error(`expected ready, got ${card.analyze_status}`);
  return card;
}

function resumeInput(): HTMLInputElement {
  const el = screen.getByTestId('resume-field').querySelector('input[type="file"]');
  if (!(el instanceof HTMLInputElement)) throw new Error('missing resume input');
  return el;
}

function chooseResume(file: File) {
  const zone = screen.getByTestId('resume-field').querySelector('[role="button"]');
  if (!(zone instanceof HTMLElement)) throw new Error('missing re-upload control');
  fireEvent.click(zone);
  const input = resumeInput();
  const list = {
    0: file,
    length: 1,
    item: (index: number) => (index === 0 ? file : null),
  } as unknown as FileList;
  Object.defineProperty(input, 'files', { configurable: true, value: list });
  fireEvent.change(input);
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

function renderStage(card: PrepCard) {
  const client = makeQueryClient();
  client.setQueryDefaults(qk.jobCard(card.id!), {
    staleTime: Infinity,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  client.setQueryData(qk.jobCard(card.id!), card);
  const view = render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <CardStage id={card.id!} view="analysis" pollMs={60_000} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { client, ...view };
}

function regenCalls() {
  return calls.filter(
    (line) =>
      /\/(breakdown|match|retry|questions)$/.test(line) ||
      /^PATCH \/api\/v1\/job-cards\//.test(line),
  );
}

beforeEach(() => {
  calls.length = 0;
  bytesByName.clear();
  globalThis.File = NodeFile as unknown as typeof File;
  restoreFetch = bridgeResumeUpload();
  server.events.on('request:start', watchRequest);
});

afterEach(() => {
  restoreFetch();
  globalThis.File = DomFile;
  server.events.removeListener('request:start', watchRequest);
  cleanup();
});

describe('AC-09-41 用户重传后的 prep.resume_updated', () => {
  it('AC-09-41 用户重传成功后直接显示 prep.resume_updated，不自动重新生成、不扣次', async () => {
    const card = await readyCard();
    expect(card.notice ?? null).not.toBe('updated');
    const quota = mockPrep.quota();
    calls.length = 0;
    renderEdit(card);
    const next = new DomFile(['第二份简历'], 'next.txt', { type: 'text/plain' });
    bytesByName.set('next.txt', new TextEncoder().encode('第二份简历'));
    chooseResume(next);
    const toast = await screen.findByRole('status');
    expect(toast.getAttribute('data-copy-key')).toBe('prep.resume_updated');
    expect(toast.textContent).toBe(t('prep.resume_updated'));
    expect(regenCalls()).toEqual([]);
    expect(mockPrep.quota()).toEqual(quota);
    const again = await getCard(card.id!);
    expect(again.resume_file_id).toBe(card.resume_file_id);
    expect(again.notice ?? null).not.toBe('updated');
    expect(again.analyze_status).toBe('ready');
    expect(again.phase).not.toBe('running');
  });

  it('AC-09-41 J14 后重传不弹 prep.resume_updated，免费文案仍不由这次上传直接弹出', async () => {
    const card = await readyCard();
    mockPrep.setNotice(card.id!, 'redact_failed');
    const j14 = await getCard(card.id!);
    expect(j14.redact_status).toBe('failed');
    expect(j14.j14_free_regen_used).toBeFalsy();
    const quota = mockPrep.quota();
    calls.length = 0;
    renderEdit(j14);
    const next = new DomFile(['洗干净的简历'], 'clean.txt', { type: 'text/plain' });
    bytesByName.set('clean.txt', new TextEncoder().encode('洗干净的简历'));
    chooseResume(next);
    await waitFor(() => {
      expect(screen.getByTestId('resume-field').textContent).toContain('clean.txt');
    });
    expect(document.querySelector('[data-copy-key="prep.resume_updated"]')).toBeNull();
    expect(document.querySelector('[data-copy-key="prep.resume_updated_free"]')).toBeNull();
    expect(regenCalls()).toEqual([]);
    expect(mockPrep.quota()).toEqual(quota);
  });

  it('AC-09-41(b) 无 MSW notice 时 J14 重传显示 prep.resume_updated_free，恢复后 CardStage 显示 J19b', async () => {
    resetJ14Recovery();
    const card = await readyCard();
    const failed: PrepCard = {
      ...card,
      redact_status: 'failed',
      redact_fail_reason: 'strong_rule_hit',
      notice: null,
      j14_free_regen_used: false,
      has_resume: false,
    };
    const quota = mockPrep.quota();
    calls.length = 0;
    renderEdit(failed);
    const next = new DomFile(['洗干净的简历'], 'clean-free.txt', { type: 'text/plain' });
    bytesByName.set('clean-free.txt', new TextEncoder().encode('洗干净的简历'));
    chooseResume(next);
    const toast = await screen.findByRole('status');
    expect(toast.getAttribute('data-copy-key')).toBe('prep.resume_updated_free');
    expect(toast.textContent).toBe(t('prep.resume_updated_free'));
    expect(document.querySelector('[data-copy-key="prep.resume_updated"]')).toBeNull();
    expect(regenCalls()).toEqual([]);
    expect(mockPrep.quota()).toEqual(quota);
    cleanup();

    const recovered: PrepCard = {
      ...failed,
      redact_status: 'ok',
      redact_fail_reason: null,
      has_resume: true,
      resume_file_id: 'replaced-resume',
      notice: null,
      j14_free_regen_used: false,
    };
    const pinned = renderStage(recovered);
    const free = await screen.findByText(t('prep.resume_updated_free'));
    expect(free.closest('[data-cell]')?.getAttribute('data-cell')).toBe('J19b');
    expect(free.closest('[data-copy-key]')?.getAttribute('data-copy-key')).toBe(
      'prep.resume_updated_free',
    );
    expect(document.querySelector('[data-cell="J14"]')).toBeNull();
    act(() => {
      pinned.client.setQueryData(qk.jobCard(card.id!), {
        ...recovered,
        j14_free_regen_used: true,
      });
    });
    await waitFor(() => {
      expect(document.querySelector('[data-cell="J19b"]')).toBeNull();
    });
    cleanup();

    resetJ14Recovery();
    const watching = renderStage(failed);
    expect(
      (await screen.findByText(t('prep.resume_redact_failed')))
        .closest('[data-cell]')
        ?.getAttribute('data-cell'),
    ).toBe('J14');
    expect(document.querySelector('[data-cell="J19b"]')).toBeNull();
    act(() => {
      watching.client.setQueryData(qk.jobCard(card.id!), recovered);
    });
    await waitFor(() => {
      expect(document.querySelector('[data-cell="J19b"]')?.getAttribute('data-copy-key')).toBe(
        'prep.resume_updated_free',
      );
    });
    expect(document.querySelector('[data-cell="J14"]')).toBeNull();
    expect(regenCalls()).toEqual([]);
  });
});
