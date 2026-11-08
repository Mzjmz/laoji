import { describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/internal/cron/route';
import { DAILY_SWEEP_NAMES, setDailySweepFns } from '@/server/cron/daily';
import { resolveError } from '@/lib/errors';
import {
  sweepExpiredExports,
  sweepStaleExports,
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
      async failStale() {
        return 0;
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

const STALE_MS = 20 * 60 * 1000;
type StaleStatus = 'queued' | 'generating' | 'succeeded' | 'failed';
interface StaleJob {
  id: string;
  status: StaleStatus;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  error: string | null;
}

/** 与 exportCleanupDeps.failStale 同一规则：queued 比 created_at，generating 比 started_at，早于 cutoff 才改。 */
function staleHarness(nowMs: number) {
  const rows: StaleJob[] = [];
  const cutoffs: string[] = [];
  const limits: number[] = [];
  const deps: ExportCleanupDeps = {
    repo: {
      async findExpired() {
        return [];
      },
      async markFileDeleted() {},
      async failStale(cutoffIso, limit) {
        cutoffs.push(cutoffIso);
        limits.push(limit);
        const cutoff = Date.parse(cutoffIso);
        const finishedAt = new Date(nowMs).toISOString();
        const take = (status: 'queued' | 'generating', column: 'created_at' | 'started_at') =>
          rows
            .filter((row) => {
              if (row.status !== status) return false;
              const at = Date.parse(row[column] ?? '');
              return Number.isFinite(at) && at < cutoff;
            })
            .sort(
              (a, b) =>
                (a[column] ?? '').localeCompare(b[column] ?? '') || a.id.localeCompare(b.id),
            );
        let changed = 0;
        for (const row of [...take('queued', 'created_at'), ...take('generating', 'started_at')]) {
          if (changed >= limit) break;
          row.status = 'failed';
          row.error = 'export_failed';
          row.finished_at = finishedAt;
          changed += 1;
        }
        return changed;
      },
    },
    storage: {
      async remove() {},
    },
  };
  return {
    rows,
    deps,
    cutoffs,
    limits,
    add(over: Partial<StaleJob> & Pick<StaleJob, 'status'>): StaleJob {
      const row: StaleJob = {
        id: crypto.randomUUID(),
        created_at: new Date(nowMs).toISOString(),
        started_at: null,
        finished_at: null,
        error: null,
        ...over,
      };
      rows.push(row);
      return row;
    },
  };
}

describe('T78-02 每日清扫收尾卡住的导出', () => {
  it('只把超过 20 分钟的 queued 和 generating 写成 failed', async () => {
    const nowMs = Date.parse('2026-11-08T12:00:00.000Z');
    const now = new Date(nowMs);
    const at = (delta: number) => new Date(nowMs + delta).toISOString();
    const h = staleHarness(nowMs);
    const queuedOld = h.add({ status: 'queued', created_at: at(-STALE_MS - 1) });
    const queuedExact = h.add({ status: 'queued', created_at: at(-STALE_MS) });
    const queuedFresh = h.add({ status: 'queued', created_at: at(-STALE_MS + 1) });
    const generatingOld = h.add({
      status: 'generating',
      created_at: at(-STALE_MS),
      started_at: at(-STALE_MS - 1),
    });
    const generatingExact = h.add({
      status: 'generating',
      created_at: at(-2 * STALE_MS),
      started_at: at(-STALE_MS),
    });
    const generatingFreshStart = h.add({
      status: 'generating',
      created_at: at(-2 * STALE_MS),
      started_at: at(-60_000),
    });
    const generatingNoStart = h.add({
      status: 'generating',
      created_at: at(-2 * STALE_MS),
      started_at: null,
    });
    const queuedIgnoresStart = h.add({
      status: 'queued',
      created_at: at(-60_000),
      started_at: at(-2 * STALE_MS),
    });
    const succeeded = h.add({
      status: 'succeeded',
      created_at: at(-2 * STALE_MS),
      started_at: at(-2 * STALE_MS),
      finished_at: at(-STALE_MS),
      error: null,
    });
    const alreadyFailed = h.add({
      status: 'failed',
      created_at: at(-2 * STALE_MS),
      started_at: at(-2 * STALE_MS),
      finished_at: at(-STALE_MS),
      error: 'export_failed',
    });
    const before = {
      queuedExact: { ...queuedExact },
      queuedFresh: { ...queuedFresh },
      generatingExact: { ...generatingExact },
      generatingFreshStart: { ...generatingFreshStart },
      generatingNoStart: { ...generatingNoStart },
      queuedIgnoresStart: { ...queuedIgnoresStart },
      succeeded: { ...succeeded },
      alreadyFailed: { ...alreadyFailed },
    };
    await expect(sweepStaleExports(now, h.deps)).resolves.toBe(2);
    expect(h.cutoffs).toEqual([at(-STALE_MS)]);
    expect(h.limits).toEqual([500]);
    expect(queuedOld).toMatchObject({
      status: 'failed',
      error: 'export_failed',
      finished_at: now.toISOString(),
      created_at: at(-STALE_MS - 1),
    });
    expect(generatingOld).toMatchObject({
      status: 'failed',
      error: 'export_failed',
      finished_at: now.toISOString(),
      started_at: at(-STALE_MS - 1),
    });
    expect({
      queuedExact,
      queuedFresh,
      generatingExact,
      generatingFreshStart,
      generatingNoStart,
      queuedIgnoresStart,
      succeeded,
      alreadyFailed,
    }).toEqual(before);
    await expect(sweepStaleExports(now, h.deps)).resolves.toBe(0);
    expect(h.limits).toEqual([500, 500]);
    expect(queuedOld.status).toBe('failed');
  });

  it('一批最多改 500 行，剩下的下一轮再改', async () => {
    const nowMs = Date.parse('2026-11-08T12:00:00.000Z');
    const h = staleHarness(nowMs);
    for (let i = 0; i < 501; i += 1) {
      h.add({ status: 'queued', created_at: new Date(nowMs - STALE_MS - 1).toISOString() });
    }
    await expect(sweepStaleExports(new Date(nowMs), h.deps)).resolves.toBe(500);
    await expect(sweepStaleExports(new Date(nowMs), h.deps)).resolves.toBe(1);
    expect(h.rows.every((row) => row.status === 'failed')).toBe(true);
  });

  it('failStale 抛错时其它清扫照常跑，HTTP 仍是 500', async () => {
    const calls: string[] = [];
    const prev = process.env.CRON_SECRET;
    process.env.CRON_SECRET = 'cron-secret-test';
    const deps: ExportCleanupDeps = {
      repo: {
        async findExpired() {
          return [];
        },
        async markFileDeleted() {},
        async failStale() {
          throw new Error('failStale boom');
        },
      },
      storage: { async remove() {} },
    };
    setDailySweepFns({
      delete_originals: async () => {
        calls.push('delete_originals');
        return 1;
      },
      sweepExpiredPptFiles: async () => {
        calls.push('sweepExpiredPptFiles');
        return 2;
      },
      sweepExpiredExports: async () => {
        calls.push('sweepExpiredExports');
        return 3;
      },
      sweepStaleExports: async (now) => {
        calls.push('sweepStaleExports');
        return sweepStaleExports(now, deps);
      },
    });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await POST(
        new Request('http://localhost/api/internal/cron?job=delete_originals', {
          method: 'POST',
          headers: { authorization: 'Bearer cron-secret-test' },
        }),
      );
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({
        code: 'INTERNAL_ERROR',
        message: 'cron failed',
        jobs: [
          { name: 'delete_originals', ok: true, swept: 1 },
          { name: 'sweepExpiredPptFiles', ok: true, swept: 2 },
          { name: 'sweepExpiredExports', ok: true, swept: 3 },
          { name: 'sweepStaleExports', ok: false, swept: 0 },
        ],
      });
      expect(calls).toEqual([...DAILY_SWEEP_NAMES]);
      const logged = spy.mock.calls.map((call) => String(call[0])).join('\n');
      expect(logged).toContain('"job":"sweepStaleExports"');
      expect(logged).toContain('"event":"cron_failed"');
      expect(logged.includes('failStale boom') || logged.includes('cron-secret-test')).toBe(false);
    } finally {
      spy.mockRestore();
      setDailySweepFns(null);
      if (prev === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = prev;
    }
  });
});
