import { describe, expect, it } from 'vitest';
import { resolveError } from '@/lib/errors';
import { HttpError } from '@/server/http/respond';
import { sweepExpiredPptFiles, type PptCleanupDeps } from '@/server/ppt/cleanup';
import { PptDownloadDb, reissuePptDownloadLink, type PptDownloadRow } from '@/server/ppt/download';
import { memCtx, UID } from '../kb/helpers';

const DAY = 86_400_000;
const GEN = Date.parse('2026-10-01T02:00:00.000Z');
const SECRET = 'test-secret';

function world() {
  const db = new PptDownloadDb();
  const objects = new Set<string>();
  const logs: string[] = [];
  const fail = new Set<string>();
  let nowMs = GEN;
  const ctx = memCtx();
  ctx.clock = { now: () => new Date(nowMs) };
  const seed = (over: Partial<PptDownloadRow> = {}): PptDownloadRow => {
    const id = crypto.randomUUID();
    const row: PptDownloadRow = {
      userId: UID,
      status: 'succeeded',
      fileKey: `${UID}/${id}.pptx`,
      filePresent: true,
      fileExpiresAt: new Date(GEN + 30 * DAY).toISOString(),
      downloadUrlExpiresAt: new Date(GEN + 7 * DAY).toISOString(),
      linkReissueDate: null,
      linkReissueCount: 0,
      ...over,
      id,
    };
    db.rows.set(id, row);
    if (row.fileKey) objects.add(row.fileKey);
    return row;
  };
  const deps: PptCleanupDeps = {
    repo: {
      async findExpired(_nowIso, limit) {
        return [...db.rows.values()].slice(0, limit);
      },
      async markFileDeleted(row) {
        const stored = db.rows.get(row.id);
        if (!stored || stored.userId !== row.userId) throw new Error('ppt mark');
        stored.fileKey = null;
        stored.filePresent = false;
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
  return { db, seed, deps, objects, logs, fail, ctx, setNow: (ms: number) => (nowMs = ms) };
}

async function gone(w: ReturnType<typeof world>, id: string): Promise<HttpError> {
  try {
    await reissuePptDownloadLink(w.ctx, w.db, id, SECRET);
  } catch (e) {
    if (e instanceof HttpError) return e;
    throw e;
  }
  throw new Error('expected 410');
}

describe('F12 PPT 文件到期删除', () => {
  it('只删除 file_expires_at 已过的文件，未到期与已无 file_key 不动', async () => {
    const w = world();
    const now = new Date(GEN + 30 * DAY);
    const due = w.seed({ fileExpiresAt: new Date(now.getTime() - 1).toISOString() });
    const kept = [
      w.seed({ fileExpiresAt: now.toISOString() }),
      w.seed({ fileExpiresAt: new Date(now.getTime() + DAY).toISOString() }),
      w.seed({ fileExpiresAt: null }),
    ];
    const cleared = w.seed({
      fileExpiresAt: new Date(now.getTime() - DAY).toISOString(),
      fileKey: null,
      filePresent: false,
    });
    const dueKey = due.fileKey ?? '';
    await expect(sweepExpiredPptFiles(now, w.deps)).resolves.toBe(1);
    expect(w.objects.has(dueKey)).toBe(false);
    expect(due).toMatchObject({ fileKey: null, filePresent: false });
    for (const row of kept) expect(row.filePresent && w.objects.has(row.fileKey ?? '')).toBe(true);
    expect(cleared.fileKey).toBeNull();
    expect(w.logs).toEqual([]);
  });

  it('删除失败只记日志不抛出，下一轮再删', async () => {
    const w = world();
    const at = new Date(GEN + 30 * DAY).toISOString();
    const now = new Date(GEN + 30 * DAY + 1);
    const bad = w.seed({ fileExpiresAt: at });
    const ok = w.seed({ fileExpiresAt: at });
    const badKey = bad.fileKey ?? '';
    w.fail.add(badKey);
    await expect(sweepExpiredPptFiles(now, w.deps)).resolves.toBe(1);
    expect(w.logs[0]).toBe(
      JSON.stringify({ code: 'PPT_FILE_DELETE_FAILED', user_id: UID, task_id: bad.id }),
    );
    expect(w.objects.has(badKey) && bad.filePresent).toBe(true);
    expect(ok).toMatchObject({ fileKey: null, filePresent: false });
    w.fail.clear();
    await expect(sweepExpiredPptFiles(now, w.deps)).resolves.toBe(1);
    expect(bad).toMatchObject({ fileKey: null, filePresent: false });
    expect(w.objects.has(badKey)).toBe(false);
    expect(w.logs).toHaveLength(1);
  });

  it('打上标记后，入口期内 download-link 返回 410 file_deleted', async () => {
    const w = world();
    const row = w.seed();
    const sweepAt = new Date(GEN + 30 * DAY + 1);
    await expect(sweepExpiredPptFiles(sweepAt, w.deps)).resolves.toBe(1);
    expect(row).toMatchObject({ fileKey: null, filePresent: false });
    w.setNow(sweepAt.getTime());
    expect((await gone(w, row.id)).details).toEqual({ reason: 'entry_closed' });
    w.setNow(GEN + DAY);
    const err = await gone(w, row.id);
    expect(err).toMatchObject({
      status: 410,
      code: 'GONE',
      message: '文件已被清理，请重新生成',
      details: { reason: 'file_deleted' },
    });
    expect(
      resolveError({ code: err.code, message: err.message, details: err.details }, 'ppt').key,
    ).toBe('ppt.file_deleted');
  });
});
