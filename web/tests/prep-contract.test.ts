import { describe, expect, it } from 'vitest';
import { request } from '@/lib/api/client';
import { isJobCardInFlight } from '@/lib/api/hooks';
import { ApiError, resolveError } from '@/lib/errors';
import { limitsFrom } from '@/lib/prep/limits';
import type { PrepCard, PrepChecklistItem } from '@/lib/prep/types';
import { mockPrep } from '@/mocks/fe-a-prep';

const JD =
  '负责数据仓库模型设计、离线任务开发与数据质量治理，熟悉 Hive、Spark、SQL，能和业务对齐指标口径。'.repeat(
    2,
  );
const RESUME = '熟悉 Hive SQL 与 Spark 离线开发，做过指标口径治理。';

async function create(over: Record<string, unknown> = {}) {
  return request<PrepCard>('post', '/job-cards', {
    body: { title: '数据开发', jd_text: JD, ...over },
  });
}
async function poll(id: string) {
  let card!: PrepCard;
  for (let i = 0; i < 12; i++) {
    card = await request<PrepCard>('get', '/job-cards/{jobCardId}', { params: { jobCardId: id } });
    if (!isJobCardInFlight(card)) return card;
  }
  return card;
}
async function upload(name: string, extra?: { scenario?: string; jobCardId?: string }) {
  const fd = new FormData();
  fd.set('purpose', 'resume');
  fd.set('file', new File([RESUME], name, { type: 'text/plain' }));
  if (extra?.jobCardId) fd.set('job_card_id', extra.jobCardId);
  return request<{
    id: string;
    filename: string;
    purpose: string;
    redact_status: string | null;
  }>('post', '/files', {
    body: fd,
    headers: extra?.scenario ? { 'x-mock-scenario': extra.scenario } : undefined,
  });
}
async function caught(p: Promise<unknown>) {
  try {
    await p;
    throw new Error('expected error');
  } catch (e) {
    if (e instanceof Error && e.message === 'expected error') throw e;
    return e as ApiError;
  }
}

describe('openapi 2.2.1 裁定', () => {
  it('config 的 job_cards_max 和 resume_files_max 是整数，前端用它们做上限', async () => {
    mockPrep.setJobCardsMax(7);
    mockPrep.setResumeFilesMax(3);
    const cfg = await request<{
      job_cards_max: number;
      resume_files_max: number;
      resume_files?: unknown;
    }>('get', '/config/public');
    expect(cfg.job_cards_max).toBe(7);
    expect(cfg.resume_files_max).toBe(3);
    expect(Number.isInteger(cfg.job_cards_max)).toBe(true);
    expect(Number.isInteger(cfg.resume_files_max)).toBe(true);
    expect(cfg.resume_files).toBeUndefined();
    expect(limitsFrom(cfg)).toEqual({ jobCardsMax: 7, resumeFilesMax: 3 });
    expect(limitsFrom({ job_cards_max: '50', resume_files_max: 1.5 } as never)).toEqual({
      jobCardsMax: 50,
      resumeFilesMax: 20,
    });
    mockPrep.seedCount(7);
    const denied = await caught(create({ title: '超上限' }));
    expect(denied.status).toBe(409);
    expect(denied.code).toBe('LIMIT_EXCEEDED');
    expect(denied.details.limit).toBe(7);
  });

  it('简历份数达到 resume_files_max 时上传返回 409', async () => {
    mockPrep.setResumeFilesMax(1);
    const first = await upload('one.txt');
    expect(first).toMatchObject({ filename: 'one.txt', purpose: 'resume', redact_status: 'ok' });
    expect(typeof first.id).toBe('string');
    const denied = await caught(upload('two.txt'));
    expect(denied.status).toBe(409);
    expect(denied.code).toBe('LIMIT_EXCEEDED');
    expect(denied.details).toMatchObject({ key: 'resume_files', limit: 1 });
  });

  it('脱敏进行中返回 409 STATE_CONFLICT，reason=redacting', async () => {
    const card = await create();
    const file = await upload('pending.txt', { scenario: 'resume_pending', jobCardId: card.id });
    expect(file.redact_status).toBe('pending');
    const pending = await request<PrepCard>('get', '/job-cards/{jobCardId}', {
      params: { jobCardId: card.id! },
    });
    expect(pending.notice).toBe('pending');
    const e = await caught(
      request('post', '/job-cards/{jobCardId}/breakdown', { params: { jobCardId: card.id! } }),
    );
    expect(e.status).toBe(409);
    expect(e.code).toBe('STATE_CONFLICT');
    expect(e.details.reason).toBe('redacting');
    expect(mockPrep.quota()).toMatchObject({ used: 0, reserved: 0 });
  });

  it('job_card_id 可选：不传只上传，传了才写到对应卡', async () => {
    const card = await create();
    const alone = await upload('plain.txt');
    expect(alone.purpose).toBe('resume');
    const untouched = await request<PrepCard>('get', '/job-cards/{jobCardId}', {
      params: { jobCardId: card.id! },
    });
    expect(untouched.notice ?? null).toBeNull();
    expect(untouched.resume_file_id ?? null).toBeNull();
    const missing = await upload('orphan.txt', { jobCardId: 'missing-card' });
    expect(missing.purpose).toBe('resume');
    expect(mockPrep.cardIds()).toEqual([card.id]);
    await upload('bad.txt', { scenario: 'parse_failed', jobCardId: card.id });
    const marked = await request<PrepCard>('get', '/job-cards/{jobCardId}', {
      params: { jobCardId: card.id! },
    });
    expect(marked.notice).toBe('parse_failed');
    expect(
      resolveError(
        { code: 'STATE_CONFLICT', message: 'x', details: { reason: 'redacting' } },
        'prep',
      ).key,
    ).toBe('common.error');
  });

  it('ChecklistItem.id 是字符串，缺 id 返回 400', async () => {
    const card = await create();
    await request('post', '/job-cards/{jobCardId}/breakdown', { params: { jobCardId: card.id! } });
    const ready = await poll(card.id!);
    const items = (ready.plan?.checklist ?? []) as PrepChecklistItem[];
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) expect(typeof item.id).toBe('string');
    const missing = await caught(
      request('patch', '/job-cards/{jobCardId}/checklist', {
        params: { jobCardId: card.id! },
        body: { items: [{ text: items[0]!.text, done: true }] },
      }),
    );
    expect(missing.status).toBe(400);
    expect(missing.details.field).toBe('id');
    const saved = await request<PrepCard>('patch', '/job-cards/{jobCardId}/checklist', {
      params: { jobCardId: card.id! },
      body: { items: [{ ...items[0], done: true }] },
    });
    expect(saved.plan?.checklist?.[0]).toMatchObject({ id: items[0]!.id, done: true });
  });
});
