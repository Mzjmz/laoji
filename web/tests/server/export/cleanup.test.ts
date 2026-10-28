import { describe, expect, it } from 'vitest';
import { resolveError } from '@/lib/errors';
import {
  sweepExpiredExports,
  type ExportCleanupDeps,
  type ExportStoredFile,
} from '@/server/export/cleanup';
import type { ExportJob, ExportPorts } from '@/server/export/ports';
import { getExport } from '@/server/export/service';
import { HttpError } from '@/server/http/respond';
import { memCtx, UID } from '../kb/helpers';

const DAY = 86_400_000;
const NOW = Date.parse('2026-10-28T00:00:00.000Z');
const ISO = new Date(NOW - DAY).toISOString();

function harness() {
  const rows = new Map<string, ExportStoredFile>();
  const objects = new Set<string>();
  const logs: string[] = [];
  const signed: string[] = [];
  const fail = new Set<string>();
  let nowMs = NOW;
  const ctx = memCtx();
  ctx.clock = { now: () => new Date(nowMs) };
  const job = (over: Partial<ExportStoredFile> = {}): ExportStoredFile => {
    const id = crypto.randomUUID();
    const path = `${UID}/${id}.zip`;
    const row: ExportStoredFile = {
      id,
      user_id: UID,
      storage_path: path,
      file_key: path,
      expires_at: new Date(NOW - 1).toISOString(),
      ...over,
    };
    rows.set(id, row);
    if (row.storage_path) objects.add(row.storage_path);
    if (row.file_key) objects.add(row.file_key);
    return row;
  };
  const deps: ExportCleanupDeps = {
    repo: {
      async findExpired(_nowIso, limit) {
        return [...rows.values()].slice(0, limit);
      },
      async markFileDeleted(row) {
        const stored = rows.get(row.id);
        if (!stored || stored.user_id !== row.user_id) throw new Error('export mark');
        stored.storage_path = null;
        stored.file_key = null;
      },
    },
    storage: {
      async remove(key) {
        if (fail.has(key)) throw new Error('remove failed');
        objects.delete(key);
      },
    },
    log: (line) => logs.push(line),
  };
  const ports = {
    jobs: {
      async get(userId: string, id: string): Promise<ExportJob | null> {
        const row = rows.get(id);
        if (!row || row.user_id !== userId) return null;
        return {
          ...row,
          scope: 'all',
          space_id: null,
          status: 'succeeded',
          error: null,
          started_at: ISO,
          finished_at: ISO,
          created_at: ISO,
        } as ExportJob;
      },
    },
    storage: {
      async signedUrl(path: string, expiresSec: number) {
        if (!objects.has(path)) throw new Error('missing');
        signed.push(path);
        return `https://storage.local/exports/${path}?e=${expiresSec}`;
      },
    },
  } as ExportPorts;
  return {
    job,
    deps,
    ports,
    ctx,
    objects,
    logs,
    signed,
    fail,
    setNow: (ms: number) => (nowMs = ms),
  };
}

async function expectGone(h: ReturnType<typeof harness>, id: string) {
  const caught = await getExport(h.ctx, id, h.ports).then(
    () => null,
    (e: unknown) => e,
  );
  expect(caught).toBeInstanceOf(HttpError);
  const err = caught as HttpError;
  expect(err).toMatchObject({ status: 410, code: 'GONE', details: { reason: 'expired' } });
  expect(
    resolveError({ code: err.code, message: err.message, details: err.details }, 'export'),
  ).toMatchObject({ key: 'export.link_expired', text: '导出链接已过期' });
}

describe('F14 导出文件到期删除', () => {
  it('只删除 expires_at 已过的对象，未到期与正好到期不动', async () => {
    const h = harness();
    const now = new Date(NOW);
    const due = h.job({ expires_at: new Date(NOW - 1).toISOString() });
    const exact = h.job({ expires_at: now.toISOString() });
    const future = h.job({ expires_at: new Date(NOW + 1).toISOString() });
    const legacy = h.job({
      storage_path: null,
      file_key: `${UID}/legacy.zip`,
      expires_at: new Date(NOW - DAY).toISOString(),
    });
    h.job({ storage_path: null, file_key: null, expires_at: new Date(NOW - DAY).toISOString() });
    await expect(sweepExpiredExports(now, h.deps)).resolves.toBe(2);
    expect(due).toMatchObject({ storage_path: null, file_key: null });
    expect(h.objects.has(`${UID}/${due.id}.zip`)).toBe(false);
    expect(h.objects.has(exact.file_key ?? '') && exact.storage_path).toBeTruthy();
    expect(h.objects.has(future.file_key ?? '')).toBe(true);
    expect(legacy).toMatchObject({ storage_path: null, file_key: null });
    expect(h.objects.has(`${UID}/legacy.zip`)).toBe(false);
    expect(h.logs).toEqual([]);
  });

  it('删除失败只记日志不抛出，下一轮再删', async () => {
    const h = harness();
    const bad = h.job();
    const ok = h.job();
    const badKey = bad.file_key ?? '';
    h.fail.add(badKey);
    await expect(sweepExpiredExports(new Date(NOW), h.deps)).resolves.toBe(1);
    expect(h.logs[0]).toBe(
      JSON.stringify({ code: 'EXPORT_FILE_DELETE_FAILED', user_id: UID, task_id: bad.id }),
    );
    expect(h.objects.has(badKey) && bad.file_key).toBeTruthy();
    expect(ok).toMatchObject({ storage_path: null, file_key: null });
    h.fail.clear();
    await expect(sweepExpiredExports(new Date(NOW), h.deps)).resolves.toBe(1);
    expect(bad).toMatchObject({ storage_path: null, file_key: null });
    expect(h.objects.has(badKey)).toBe(false);
    expect(h.logs).toHaveLength(1);
  });

  it('AC-14-4 文件删除后 GET 仍是 410 export.link_expired', async () => {
    const h = harness();
    const fresh = h.job({ expires_at: new Date(NOW + DAY).toISOString() });
    const due = h.job({ expires_at: new Date(NOW - 1).toISOString() });
    h.setNow(NOW - 1);
    expect((await getExport(h.ctx, fresh.id, h.ports)).download_url).toContain(
      'https://storage.local/exports/',
    );
    h.setNow(NOW);
    await expect(sweepExpiredExports(new Date(NOW), h.deps)).resolves.toBe(1);
    expect(due.storage_path === null && !h.objects.has(`${UID}/${due.id}.zip`)).toBe(true);
    expect(h.objects.has(`${UID}/${fresh.id}.zip`)).toBe(true);
    h.signed.length = 0;
    await expectGone(h, due.id);
    expect(h.signed).toEqual([]);
  });
});
