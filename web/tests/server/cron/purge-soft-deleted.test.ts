// F04：软删超过 30 天硬删。29 天、正好 30 天、未软删都留下。返回各类 swept。
import { describe, expect, it, vi } from 'vitest';
import { CRON_JOBS } from '@/server/cron/jobs';
import {
  memoryPurgeStore,
  purgeSoftDeleted,
  type PurgeKind,
  type PurgeStore,
} from '@/server/cron/purge';
import { MemoryRepo } from '@/server/kb/repo/memory';
import type { CategoryRow, EntryRow, SpaceRow } from '@/server/kb/repo/types';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-10-28T00:00:00.000Z');
const at = (days: number) => new Date(NOW - days * DAY).toISOString();
const when = (days: number | null) => (days === null ? null : at(days));
const ids = (rows: { id: string }[]) => rows.map((row) => row.id).sort();
const sp = (id: string, days: number | null) => ({ id, deleted_at: when(days) }) as SpaceRow;
const cat = (id: string, space_id: string, days: number | null, parent_id: string | null = null) =>
  ({ id, space_id, parent_id, deleted_at: when(days) }) as CategoryRow;
const en = (id: string, space_id: string, category_id: string, days: number | null) =>
  ({ id, space_id, category_id, deleted_at: when(days) }) as EntryRow;

describe('purge_soft_deleted', () => {
  it('31 天硬删，29 天、正好 30 天和未软删保留，并返回各类数量', async () => {
    const repo = new MemoryRepo();
    repo.spaces.push(
      sp('old', 31),
      sp('young', 29),
      sp('live', null),
      sp('exact', 30),
      sp('hold', null),
      sp('nest', null),
      sp('lag', 31),
    );
    repo.categories.push(
      cat('old', 'old', 31),
      cat('young', 'young', 29),
      cat('live', 'live', null),
      cat('exact', 'exact', 30),
      cat('hold', 'hold', 31),
      cat('parent', 'nest', 31),
      cat('child', 'nest', null, 'parent'),
      cat('lag', 'lag', 29),
    );
    repo.entries.push(
      en('old', 'old', 'old', 31),
      en('young', 'young', 'young', 29),
      en('live', 'live', 'live', null),
      en('exact', 'exact', 'exact', 30),
      en('hold', 'hold', 'hold', 29),
      en('lag', 'lag', 'lag', 29),
    );
    const result = await purgeSoftDeleted(new Date(NOW), memoryPurgeStore(repo));
    expect(result).toEqual({
      swept: 3,
      jobs: [
        { name: 'entry', ok: true, swept: 1 },
        { name: 'category', ok: true, swept: 1 },
        { name: 'space', ok: true, swept: 1 },
      ],
    });
    expect(ids(repo.entries)).toEqual(['exact', 'hold', 'lag', 'live', 'young']);
    expect(ids(repo.categories)).toEqual('child exact hold lag live parent young'.split(' '));
    expect(ids(repo.spaces)).toEqual('exact hold lag live nest young'.split(' '));
  });

  it('每批最多 500 行，多于 500 的在后续批次删掉', async () => {
    const repo = new MemoryRepo();
    repo.spaces.push(sp('host', null));
    repo.categories.push(cat('host', 'host', null));
    const cutoff = NOW - 30 * DAY;
    repo.entries.push(en('live', 'host', 'host', null));
    for (let i = 0; i < 501; i++) {
      const row = en(String(i).padStart(3, '0'), 'host', 'host', 31);
      row.deleted_at = new Date(cutoff - (501 - i) * 1000).toISOString();
      repo.entries.push(row);
    }
    const limits: number[] = [];
    const inner = memoryPurgeStore(repo);
    const store: PurgeStore = {
      listExpired(kind, cutoffIso, limit) {
        if (kind === 'entry') limits.push(limit);
        return inner.listExpired(kind, cutoffIso, limit);
      },
      deleteIds: (kind, idList) => inner.deleteIds(kind, idList),
    };
    const result = await purgeSoftDeleted(new Date(NOW), store);
    expect(limits).toEqual([500, 500]);
    expect(result.jobs[0]).toEqual({ name: 'entry', ok: true, swept: 501 });
    expect(ids(repo.entries)).toEqual(['live']);
    expect(repo.categories).toHaveLength(1);
    expect(repo.spaces).toHaveLength(1);
  });

  it('某一类失败不挡住另外两类', async () => {
    const repo = new MemoryRepo();
    repo.spaces.push(sp('empty', 31), sp('host', null), sp('bin', null));
    repo.categories.push(cat('host', 'host', null), cat('bin', 'bin', 31));
    repo.entries.push(en('gone', 'host', 'host', 31), en('bin', 'bin', 'bin', null));
    const inner = memoryPurgeStore(repo);
    const seen: PurgeKind[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const result = await purgeSoftDeleted(new Date(NOW), {
      listExpired: (kind, cutoffIso, limit) => inner.listExpired(kind, cutoffIso, limit),
      async deleteIds(kind, idList) {
        seen.push(kind);
        if (kind === 'category') throw new Error('category down');
        return inner.deleteIds(kind, idList);
      },
    });
    expect(seen).toEqual(['entry', 'category', 'space']);
    expect(result.swept).toBe(2);
    expect(result.jobs.map((job) => [job.name, job.ok, job.swept])).toEqual([
      ['entry', true, 1],
      ['category', false, 0],
      ['space', true, 1],
    ]);
    expect(ids(repo.entries)).toEqual(['bin']);
    expect(ids(repo.categories)).toEqual(['bin', 'host']);
    expect(ids(repo.spaces)).toEqual(['bin', 'host']);
    const logged = JSON.stringify(spy.mock.calls);
    expect(logged).toContain('cron_failed');
    expect(logged).toContain('purge_soft_deleted:category');
    expect(logged).not.toContain('category down');
    spy.mockRestore();
  });

  it('已注册到每日任务表', () => {
    expect(typeof CRON_JOBS.purge_soft_deleted).toBe('function');
  });
});
