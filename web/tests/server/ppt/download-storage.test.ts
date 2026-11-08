import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/v1/ppt/projects/[projectId]/download-link/route';
import * as supabaseDb from '@/server/db/supabase';
import { setDeps } from '@/server/kb/context';
import {
  createPptStorageSigner,
  PptDownloadDb,
  setPptDownloadClient,
  setPptDownloadDb,
  type PptDownloadRow,
  type PptStorageClient,
} from '@/server/ppt/download';
import { OTHER, UID } from '../kb/helpers';
import { call, installMemDeps, TOKEN } from '../kb/route-helpers';

const DAY = 86_400_000;
const GEN = Date.parse('2026-10-01T02:00:00.000Z');
const KEY = 'svc-role-key-do-not-leak';
const SIGNED = 'https://abc.supabase.co/storage/v1/object/sign/ppt/file.pptx?token=eyJ.e30.sig';
const st = installMemDeps();
let nowMs = GEN;
const post = (id: string) => call(POST, 'POST', { params: { projectId: id } });

beforeEach(() => {
  nowMs = GEN;
  setPptDownloadClient(null);
  setPptDownloadDb(null);
  setDeps({
    repo: st.repo,
    clock: { now: () => new Date(nowMs) },
    tokens: { verify: async (t) => (t === TOKEN ? UID : null) },
    rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
    embedder: st.embedder,
    llm: st.llm,
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  setPptDownloadClient(null);
  setPptDownloadDb(null);
});

type Row = Record<string, unknown>;
type Sign = { data: { signedUrl: string } | null; error: { message?: string } | null };

function project(id: string, over: Row = {}): Row {
  return {
    id,
    user_id: UID,
    status: 'succeeded',
    file_key: `${UID}/${id}.pptx`,
    file_expires_at: new Date(GEN + 30 * DAY).toISOString(),
    download_url_expires_at: new Date(GEN + 7 * DAY).toISOString(),
    link_reissue_date: null,
    link_reissue_count: 0,
    ...over,
  };
}

function fake(
  rows: Row[],
  sign: () => Sign = () => ({ data: { signedUrl: SIGNED }, error: null }),
) {
  const log: string[] = [];
  const signs: { bucket: string; path: string; expiresIn: number }[] = [];
  const hit = (filters: [string, unknown][]) =>
    rows.filter((row) => filters.every(([k, v]) => row[k] === v));
  const client = {
    from() {
      const filters: [string, unknown][] = [];
      let upd: Row | null = null;
      const api: Record<string, unknown> = {
        select: (cols: string) => (log.push(String(cols)), api),
        update: (body: Row) => ((upd = body), api),
        eq: (k: string, v: unknown) => (filters.push([k, v]), api),
        maybeSingle: () => Promise.resolve({ data: hit(filters)[0] ?? null, error: null }),
        then: (ok: (value: unknown) => unknown) => {
          for (const row of hit(filters)) if (upd) Object.assign(row, upd);
          return Promise.resolve({ error: null }).then(ok);
        },
      };
      return api;
    },
    storage: {
      from: (bucket: string) => ({
        createSignedUrl: (path: string, expiresIn: number) => (
          signs.push({ bucket, path, expiresIn }),
          Promise.resolve(sign())
        ),
      }),
    },
  };
  return { client, log, signs, rows };
}

function useSupabase(client: object) {
  vi.stubEnv('PPT_REPO', 'supabase');
  vi.stubEnv('SUPABASE_URL', 'https://abc.supabase.co');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', KEY);
  setPptDownloadClient(client);
}

function bucket(sign: Sign): PptStorageClient {
  return { storage: { from: () => ({ createSignedUrl: async () => sign }) } };
}

describe('PPT Storage 签名下载', () => {
  it('AC-12-9 expires_at 为 now+10 分钟，URL 不含 service key', async () => {
    const id = crypto.randomUUID();
    const db = fake([project(id)]);
    useSupabase(db.client);
    const res = await post(id);
    expect(res.status).toBe(200);
    expect(res.body?.expires_at).toBe(new Date(nowMs + 600_000).toISOString());
    expect(res.body?.url).toBe(SIGNED);
    expect(JSON.stringify(res.body)).not.toContain(KEY);
    expect(String(res.body?.url)).not.toContain('files.local');
    expect(db.signs).toEqual([{ bucket: 'ppt', path: `${UID}/${id}.pptx`, expiresIn: 600 }]);
    expect(db.log.some((line) => line.includes('link_reissue_'))).toBe(true);
    expect(db.rows[0]).toMatchObject({ link_reissue_count: 1, link_reissue_date: '2026-10-01' });
  });

  it('AC-12-9 对象不存在为 410 file_deleted；入口关闭与他人项目不签名', async () => {
    const id = crypto.randomUUID();
    const db = fake([project(id)], () => ({ data: null, error: { message: 'Object not found' } }));
    useSupabase(db.client);
    const gone = await post(id);
    expect(gone.status).toBe(410);
    expect(gone.body).toMatchObject({ code: 'GONE', details: { reason: 'file_deleted' } });
    expect(db.rows[0]?.link_reissue_count).toBe(0);
    nowMs = GEN + 7 * DAY;
    const closed = fake([project(crypto.randomUUID())]);
    useSupabase(closed.client);
    const shut = await post(String(closed.rows[0]?.id));
    expect(shut.status).toBe(410);
    expect(shut.body).toMatchObject({ details: { reason: 'entry_closed' } });
    expect(closed.signs).toEqual([]);
  });

  it('AC-G-13 第 11 次 429 ppt_link_reissue，上海日界后重新计数', async () => {
    const id = crypto.randomUUID();
    const db = fake([project(id)]);
    useSupabase(db.client);
    for (let i = 0; i < 10; i += 1) expect((await post(id)).status).toBe(200);
    const blocked = await post(id);
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({
      code: 'QUOTA_EXCEEDED',
      details: { key: 'ppt_link_reissue' },
    });
    expect(db.signs).toHaveLength(10);
    nowMs = Date.parse('2026-10-01T16:00:00.000Z');
    expect((await post(id)).status).toBe(200);
    expect(db.rows[0]).toMatchObject({ link_reissue_count: 1, link_reissue_date: '2026-10-02' });
  });

  it('生产内存账本也走 Storage；密钥或 files.local 不返回', async () => {
    const id = crypto.randomUUID();
    const db = new PptDownloadDb();
    const row: PptDownloadRow = {
      id,
      userId: UID,
      status: 'succeeded',
      fileKey: `${UID}/${id}.pptx`,
      filePresent: true,
      fileExpiresAt: new Date(GEN + 30 * DAY).toISOString(),
      downloadUrlExpiresAt: new Date(GEN + 7 * DAY).toISOString(),
      linkReissueDate: null,
      linkReissueCount: 0,
    };
    db.rows.set(id, row);
    setPptDownloadDb(db);
    const store = fake([]);
    vi.stubEnv('APP_ENV', 'production');
    vi.stubEnv('SUPABASE_URL', 'https://abc.supabase.co');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', KEY);
    setPptDownloadClient(store.client);
    const res = await post(id);
    expect(res.status).toBe(200);
    expect(res.body?.url).toBe(SIGNED);
    expect(store.signs[0]).toMatchObject({ bucket: 'ppt', expiresIn: 600 });
    for (const url of [`https://x.test/?k=${KEY}`, 'https://files.local/ppt']) {
      const signer = createPptStorageSigner(bucket({ data: { signedUrl: url }, error: null }), {
        SUPABASE_SERVICE_ROLE_KEY: KEY,
      });
      await expect(signer('a', 600)).rejects.toMatchObject({ status: 500 });
    }
  });

  it('T76-01 生产内存账本缺 storage 配置：他人与未知 id 为 404，本人为 500', async () => {
    const own = crypto.randomUUID();
    const other = crypto.randomUUID();
    const mem = new PptDownloadDb();
    const base = (id: string, userId: string): PptDownloadRow => ({
      id,
      userId,
      status: 'succeeded',
      fileKey: `${userId}/${id}.pptx`,
      filePresent: true,
      fileExpiresAt: new Date(GEN + 30 * DAY).toISOString(),
      downloadUrlExpiresAt: new Date(GEN + 7 * DAY).toISOString(),
      linkReissueDate: null,
      linkReissueCount: 0,
    });
    mem.rows.set(own, base(own, UID));
    mem.rows.set(other, base(other, OTHER));
    setPptDownloadDb(mem);
    vi.stubEnv('APP_ENV', 'production');
    vi.stubEnv('PPT_REPO', '');
    setPptDownloadClient(null);
    const foreign = await post(other);
    expect(foreign.status).toBe(404);
    expect(foreign.body).toMatchObject({ code: 'NOT_FOUND' });
    const missing = await post(crypto.randomUUID());
    expect(missing.status).toBe(404);
    expect(missing.body).toMatchObject({ code: 'NOT_FOUND' });
    const mine = await post(own);
    expect(mine.status).toBe(500);
    expect(mine.body).toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(mem.rows.get(own)?.linkReissueCount).toBe(0);
  });

  it('T76-01 supabase 缺 service 配置时用用户客户端判属主：他人 404，本人 500', async () => {
    const own = crypto.randomUUID();
    const other = crypto.randomUUID();
    const db = fake([project(own), project(other, { user_id: OTHER })]);
    vi.stubEnv('PPT_REPO', 'supabase');
    vi.stubEnv('SUPABASE_URL', 'https://abc.supabase.co');
    vi.stubEnv('SUPABASE_ANON_KEY', 'anon-test-key');
    setPptDownloadClient(null);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('network disabled');
    });
    const userClient = vi
      .spyOn(supabaseDb, 'getUserClient')
      .mockReturnValue(db.client as unknown as ReturnType<typeof supabaseDb.getUserClient>);
    try {
      const foreign = await post(other);
      expect(foreign.status).toBe(404);
      expect(foreign.body).toMatchObject({ code: 'NOT_FOUND' });
      const mine = await post(own);
      expect(mine.status).toBe(500);
      expect(mine.body).toMatchObject({ code: 'INTERNAL_ERROR' });
      expect(db.signs).toEqual([]);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      userClient.mockRestore();
      fetchSpy.mockRestore();
    }
  });
});
