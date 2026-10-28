/** 两个 SupabasePptProjectRepo 共用一个假客户端。A 生成，B 读到同一行。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generatePptFromRepo } from '@/server/ppt/generate-service';
import { getPptProjectOnRepo } from '@/server/ppt/project-service';
import type { PptSchedule } from '@/server/ppt/projects';
import { SupabasePptProjectRepo } from '@/server/ppt/repo-supabase';
import { PPTX_MIME, setPptStorage, supabasePptStorage } from '@/server/ppt/storage';
import { unzip } from '../export/unzip';
import { err, UID, memCtx } from '../kb/helpers';
import { installMemDeps } from '../kb/route-helpers';
import { fakePptTable } from './fake-project-table';

const GEN = Date.parse('2026-10-28T02:00:00.000Z');
const DAY = 86_400_000;
const DATE = '2026-10-28';
const page = (title: string) => ({ title, points: ['甲要点', '乙要点'] });
const OUTLINE = [page('开场'), page('方法'), page('收束')];
const st = installMemDeps();
const pending: Array<() => Promise<void>> = [];
const schedule: PptSchedule = (task) => {
  pending.push(task);
};
const refuse: PptSchedule = () => {
  throw new Error('second instance must not schedule');
};
const flush = async () => {
  for (const task of pending.splice(0)) await task();
};

beforeEach(() => {
  pending.length = 0;
  setPptStorage(null);
});
afterEach(() => {
  setPptStorage(null);
  vi.restoreAllMocks();
});

async function usage() {
  const row = (await st.repo.getQuotaUsage(UID, DATE)).find((item) => item.key === 'ppt_daily');
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}

async function boot(onPut?: () => Promise<void> | void) {
  const db = fakePptTable(onPut);
  const a = new SupabasePptProjectRepo(db.client);
  const b = new SupabasePptProjectRepo(db.client);
  setPptStorage(supabasePptStorage(db.client));
  const created = await a.create({
    user_id: UID,
    conversation_id: crypto.randomUUID(),
    outline: OUTLINE,
    template_id: 'candy_purple',
    status: 'draft',
    step: 'template',
    stale_flags: { generate: true },
  });
  return { db, a, b, id: created.id, ctx: memCtx(st.repo) };
}

describe('PPT 生成仓储', () => {
  it('两个实例共用一个假客户端：A 开始生成，B 读到 succeeded，校验失败不预扣，只结算一次', async () => {
    let during: { used: number; reserved: number } | null = null;
    const { db, a, b, id, ctx } = await boot(async () => {
      during = await usage();
    });
    const settle = vi.spyOn(st.repo, 'settleQuota');
    const release = vi.spyOn(st.repo, 'releaseQuota');
    const raw = db.rows.find((item) => item.id === id);
    raw!.outline = null;
    expect(await err(generatePptFromRepo(ctx, a, id, schedule))).toMatchObject({
      details: { field: 'outline', reason: 'required' },
    });
    raw!.outline = [page('只')];
    expect(await err(generatePptFromRepo(ctx, a, id, schedule))).toMatchObject({
      details: { field: 'outline', reason: 'pages_range' },
    });
    raw!.outline = Array.from({ length: 31 }, (_, i) => page(`第${i + 1}页`));
    expect(await err(generatePptFromRepo(ctx, a, id, schedule))).toMatchObject({
      details: { field: 'outline', reason: 'pages_range' },
    });
    raw!.outline = OUTLINE;
    raw!.template_id = null;
    expect(await err(generatePptFromRepo(ctx, a, id, schedule))).toMatchObject({
      details: { field: 'template_id', reason: 'required' },
    });
    raw!.template_id = 'missing';
    expect(await err(generatePptFromRepo(ctx, a, id, schedule))).toMatchObject({
      details: { field: 'template_id', reason: 'unknown' },
    });
    raw!.template_id = 'candy_purple';
    raw!.stale_flags = { outline: true, template: true };
    expect(await err(generatePptFromRepo(ctx, a, id, schedule))).toMatchObject({
      details: { field: 'stale_flags', reason: 'needs_confirm' },
    });
    raw!.stale_flags = { generate: true };
    expect(pending).toHaveLength(0);
    expect(await usage()).toEqual({ used: 0, reserved: 0 });
    expect(settle).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
    const started = await generatePptFromRepo(ctx, a, id, schedule);
    expect(started).toMatchObject({ status: 'generating', error: null, outline: OUTLINE });
    expect(await generatePptFromRepo(ctx, b, id, refuse)).toMatchObject({ status: 'generating' });
    expect(pending).toHaveLength(1);
    expect(await usage()).toEqual({ used: 0, reserved: 1 });
    await flush();
    const key = `${UID}/${id}.pptx`;
    expect(await b.get(UID, id)).toMatchObject({
      status: 'succeeded',
      step: 'generate',
      outline: OUTLINE,
      template_id: 'candy_purple',
      stale_flags: {},
      error: null,
      file_key: key,
      file_expires_at: new Date(GEN + 30 * DAY).toISOString(),
      download_url_expires_at: new Date(GEN + 7 * DAY).toISOString(),
    });
    expect(await getPptProjectOnRepo(ctx, b, id)).toMatchObject({
      status: 'succeeded',
      step: 'generate',
      stale_flags: {},
    });
    expect(during).toEqual({ used: 0, reserved: 1 });
    expect(settle).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();
    expect(await usage()).toEqual({ used: 1, reserved: 0 });
    expect(db.uploads).toHaveLength(1);
    expect(db.uploads[0]).toMatchObject({ bucket: 'ppt', key, mime: PPTX_MIME, upsert: true });
    const names = [...unzip(Buffer.from(db.uploads[0]!.body)).keys()];
    expect(names.filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))).toHaveLength(
      OUTLINE.length,
    );
    expect(st.repo.events.filter((event) => event.name === 'ppt_generate')).toEqual([
      expect.objectContaining({
        props: { page_count: 3, template_id: 'candy_purple', success: true, duration_ms: 0 },
      }),
    ]);
  });

  it('上传失败为 failed，退回 ppt_daily，大纲保留', async () => {
    let during: { used: number; reserved: number } | null = null;
    const { db, a, b, id, ctx } = await boot(async () => {
      during = await usage();
    });
    db.setFail(true);
    const settle = vi.spyOn(st.repo, 'settleQuota');
    const release = vi.spyOn(st.repo, 'releaseQuota');
    expect((await generatePptFromRepo(ctx, a, id, schedule)).status).toBe('generating');
    await flush();
    expect(during).toEqual({ used: 0, reserved: 1 });
    expect(settle).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
    expect(await usage()).toEqual({ used: 0, reserved: 0 });
    expect(await b.get(UID, id)).toMatchObject({
      status: 'failed',
      error: 'ppt.failed',
      outline: OUTLINE,
      file_key: null,
      file_expires_at: null,
      stale_flags: { generate: true },
    });
    expect(st.repo.events.filter((event) => event.name === 'ppt_generate')[0]?.props).toEqual({
      page_count: 3,
      template_id: 'candy_purple',
      success: false,
      duration_ms: 0,
    });
  });
});
