// Q30-03：每日清扫只把 ppt_project.file_key 置空，不再写内存 pptDownloadDb。
// PPT_REPO=supabase 时 download-link 从库读行，入口期内返回 410 file_deleted。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { POST } from '@/app/api/v1/ppt/projects/[projectId]/download-link/route';
import { resolveError, type ApiErrorBody } from '@/lib/errors';
import { pptCleanupDeps } from '@/server/cron/daily';
import { setDeps } from '@/server/kb/context';
import { sweepExpiredPptFiles } from '@/server/ppt/cleanup';
import {
  PptDownloadDb,
  setPptDownloadClient,
  setPptDownloadDb,
  type PptDownloadRow,
} from '@/server/ppt/download';
import { UID } from '../kb/helpers';
import { call, installMemDeps, TOKEN } from '../kb/route-helpers';

const DAY = 86_400_000;
const GEN = Date.parse('2026-10-01T02:00:00.000Z');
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

function project(id: string, over: Row = {}): Row {
  return {
    id,
    user_id: UID,
    conversation_id: UID,
    step: 'generate',
    scope: null,
    outline: null,
    template_id: 'candy_purple',
    status: 'succeeded',
    stale_flags: {},
    error: null,
    file_key: `${UID}/${id}.pptx`,
    file_expires_at: new Date(GEN + 30 * DAY).toISOString(),
    download_url_expires_at: new Date(GEN + 7 * DAY).toISOString(),
    link_reissue_date: null,
    link_reissue_count: 0,
    created_at: new Date(GEN).toISOString(),
    updated_at: new Date(GEN).toISOString(),
    ...over,
  };
}

function table(rows: Row[]) {
  const updates: Row[] = [];
  const removed: string[] = [];
  const client = {
    from(name: string) {
      if (name !== 'ppt_project') throw new Error(`table ${name}`);
      const filters: ((row: Row) => boolean)[] = [];
      let patch: Row | null = null;
      let cap = rows.length;
      const hit = () => rows.filter((row) => filters.every((fn) => fn(row))).slice(0, cap);
      const api = {
        select() {
          return api;
        },
        update(body: Row) {
          patch = { ...body };
          updates.push(patch);
          return api;
        },
        eq(key: string, value: unknown) {
          filters.push((row) => row[key] === value);
          return api;
        },
        not(key: string, op: string, value: unknown) {
          filters.push((row) =>
            op === 'is' && value === null ? row[key] != null : row[key] !== value,
          );
          return api;
        },
        lt(key: string, value: unknown) {
          filters.push(
            (row) => typeof row[key] === 'string' && typeof value === 'string' && row[key] < value,
          );
          return api;
        },
        limit(n: number) {
          cap = n;
          return api;
        },
        maybeSingle() {
          return Promise.resolve({ data: hit()[0] ?? null, error: null });
        },
        then(
          ok: (value: { data: Row[] | null; error: null }) => unknown,
          fail?: (reason: unknown) => unknown,
        ) {
          const found = hit();
          if (patch) for (const row of found) Object.assign(row, patch);
          return Promise.resolve({ data: patch ? null : found, error: null }).then(ok, fail);
        },
      };
      return api;
    },
    storage: {
      from(bucket: string) {
        return {
          async remove(keys: string[]) {
            if (bucket !== 'ppt') return { error: { message: 'bucket' } };
            removed.push(...keys);
            return { error: null };
          },
          async createSignedUrl() {
            return {
              data: { signedUrl: 'https://abc.supabase.co/storage/v1/object/sign/ppt/x' },
              error: null,
            };
          },
        };
      },
    },
  };
  return { client: client as unknown as SupabaseClient, rows, updates, removed };
}

describe('Q30-03 每日清理不再同步内存下载账本', () => {
  it('清理后入口期内 download-link 返回 410 file_deleted，且不改 pptDownloadDb', async () => {
    const dueId = crypto.randomUUID();
    const keptId = crypto.randomUUID();
    const dueKey = `${UID}/${dueId}.pptx`;
    const db = table([
      project(dueId, { file_key: dueKey }),
      project(keptId, { file_expires_at: new Date(GEN + 40 * DAY).toISOString() }),
    ]);
    const mem = new PptDownloadDb();
    const memRow: PptDownloadRow = {
      id: dueId,
      userId: UID,
      status: 'succeeded',
      fileKey: dueKey,
      filePresent: true,
      fileExpiresAt: new Date(GEN + 30 * DAY).toISOString(),
      downloadUrlExpiresAt: new Date(GEN + 7 * DAY).toISOString(),
      linkReissueDate: null,
      linkReissueCount: 0,
    };
    mem.rows.set(dueId, memRow);
    setPptDownloadDb(mem);
    vi.stubEnv('PPT_REPO', 'supabase');
    vi.stubEnv('SUPABASE_URL', 'https://abc.supabase.co');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'svc-role-key-do-not-leak');
    setPptDownloadClient(db.client);

    const sweepAt = new Date(GEN + 30 * DAY + 1);
    await expect(sweepExpiredPptFiles(sweepAt, pptCleanupDeps(db.client))).resolves.toBe(1);

    expect(db.removed).toEqual([dueKey]);
    expect(db.updates).toEqual([{ file_key: null }]);
    expect(db.rows[0]).toMatchObject({ id: dueId, file_key: null, status: 'succeeded' });
    expect(db.rows[1]?.file_key).toBe(`${UID}/${keptId}.pptx`);
    expect(mem.rows.get(dueId)).toEqual(memRow);

    nowMs = GEN + DAY;
    const res = await post(dueId);
    expect(res.status).toBe(410);
    expect(res.body).toMatchObject({
      code: 'GONE',
      message: '文件已被清理，请重新生成',
      details: { reason: 'file_deleted' },
    });
    expect(resolveError(res.body as ApiErrorBody, 'ppt').key).toBe('ppt.file_deleted');
    expect(mem.rows.get(dueId)).toEqual(memRow);
    expect(JSON.stringify(res.body)).not.toContain('svc-role-key-do-not-leak');
  });
});
