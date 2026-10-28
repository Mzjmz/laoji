/** POST /generate 在 PPT_REPO=supabase 时走工厂仓库。开关未设时仍走 pptDb。 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as downloadLink } from '@/app/api/v1/ppt/projects/[projectId]/download-link/route';
import { POST as generate } from '@/app/api/v1/ppt/projects/[projectId]/generate/route';
import { generateRepoFor } from '@/server/ppt/generate-service';
import { PptDb, setPptDb } from '@/server/ppt/projects';
import { SupabasePptProjectRepo } from '@/server/ppt/repo-supabase';
import { PPTX_MIME, setPptStorage, supabasePptStorage } from '@/server/ppt/storage';
import { setPptDownloadClient } from '@/server/ppt/download';
import { UID } from '../kb/helpers';
import { call, installMemDeps } from '../kb/route-helpers';
import { FAKE_SIGNED_URL, fakePptTable } from './fake-project-table';

const shared = vi.hoisted(() => ({ client: null as SupabaseClient | null }));
const bag = vi.hoisted(() => ({ pending: [] as Array<() => Promise<void>> }));
vi.mock('@/server/db/supabase', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/db/supabase')>();
  return {
    ...actual,
    getUserClient: () => {
      if (!shared.client) throw new Error('ppt user client is not set');
      return shared.client;
    },
  };
});
vi.mock('next/server', () => ({
  after: (task: () => Promise<void> | void) => {
    bag.pending.push(async () => {
      await task();
    });
  },
}));

const GEN = Date.parse('2026-10-28T02:00:00.000Z');
const DATE = '2026-10-28';
const KEY = 'svc-role-key-do-not-leak';
const ORIGINAL = process.env.PPT_REPO;
const page = (title: string) => ({ title, points: ['甲要点', '乙要点'] });
const OUTLINE = [page('开场'), page('方法'), page('收束')];
const st = installMemDeps();
const restore = () => {
  if (ORIGINAL === undefined) delete process.env.PPT_REPO;
  else process.env.PPT_REPO = ORIGINAL;
};
const post = (id: string) => call(generate, 'POST', { params: { projectId: id } });
const flush = async () => {
  for (const task of bag.pending.splice(0)) await task();
};

beforeEach(() => {
  bag.pending.length = 0;
  shared.client = null;
  setPptStorage(null);
  setPptDownloadClient(null);
  setPptDb(new PptDb());
  restore();
});
afterEach(() => {
  shared.client = null;
  setPptStorage(null);
  setPptDownloadClient(null);
  setPptDb(null);
  restore();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function usage() {
  const row = (await st.repo.getQuotaUsage(UID, DATE)).find((item) => item.key === 'ppt_daily');
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}

async function boot() {
  const db = fakePptTable();
  shared.client = db.client;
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
  return { db, b, id: created.id };
}

describe('PPT 生成路由 PPT_REPO', () => {
  it('开关未设时仍走 pptDb，工厂拒绝建仓库', async () => {
    const { b, id } = await boot();
    expect(() => generateRepoFor(new Request('http://x'))).toThrow(/PPT_REPO/);
    expect((await post(id)).status).toBe(404);
    expect((await b.get(UID, id))?.status).toBe('draft');
    expect(await usage()).toEqual({ used: 0, reserved: 0 });
    expect(bag.pending).toHaveLength(0);
  });

  it('开关打开后路由用共享客户端生成，另一实例读到 succeeded，并能签下载链接', async () => {
    const { db, b, id } = await boot();
    const settle = vi.spyOn(st.repo, 'settleQuota');
    process.env.PPT_REPO = 'supabase';
    const raw = db.rows.find((item) => item.id === id);
    raw!.outline = [page('只')];
    expect((await post(id)).body?.details).toEqual({ field: 'outline', reason: 'pages_range' });
    expect(await usage()).toEqual({ used: 0, reserved: 0 });
    raw!.outline = OUTLINE;
    const started = await post(id);
    expect(started.status).toBe(202);
    expect(started.body).toMatchObject({ status: 'generating', error: null, outline: OUTLINE });
    expect(bag.pending).toHaveLength(1);
    await flush();
    const key = `${UID}/${id}.pptx`;
    expect(await b.get(UID, id)).toMatchObject({
      status: 'succeeded',
      file_key: key,
      outline: OUTLINE,
      stale_flags: {},
    });
    expect(settle).toHaveBeenCalledTimes(1);
    expect(db.uploads[0]).toMatchObject({ bucket: 'ppt', key, mime: PPTX_MIME, upsert: true });
    vi.stubEnv('SUPABASE_URL', 'https://abc.supabase.co');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', KEY);
    setPptDownloadClient(db.client);
    const link = await call(downloadLink, 'POST', { params: { projectId: id } });
    expect(link.status).toBe(200);
    expect(link.body?.url).toBe(FAKE_SIGNED_URL);
    expect(link.body?.expires_at).toBe(new Date(GEN + 600_000).toISOString());
    expect(JSON.stringify(link.body)).not.toContain(KEY);
    expect(db.signs).toEqual([{ bucket: 'ppt', path: key, expiresIn: 600 }]);
    expect(await usage()).toEqual({ used: 1, reserved: 0 });
  });
});
