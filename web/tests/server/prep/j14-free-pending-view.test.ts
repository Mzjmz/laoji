/** 详情和拆解响应都从行上读 j14_free_pending。新建为 false。 */
import { describe, expect, it } from 'vitest';
import { toJobCard } from '@/server/prep/breakdown';
import { getJobCard, PrepCardDb } from '@/server/prep/cards';
import { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import { memCtx, UID } from '../kb/helpers';

const JD = `负责离线数仓与指标口径。${'岗'.repeat(40)}`;

describe('JobCard 响应映射 j14_free_pending', () => {
  it('详情和拆解都带回行上的值，新建时为 false', async () => {
    const repo = new MemoryJobCardRepo(() => new Date('2026-11-07T00:00:00.000Z'));
    const created = await repo.create({ user_id: UID, title: '数据开发', jd_text: JD });
    const db = new PrepCardDb(repo);
    expect(toJobCard(created).j14_free_pending).toBe(false);
    expect((await getJobCard(memCtx(), db, created.id)).j14_free_pending).toBe(false);
    const row = repo.rows.get(created.id);
    if (!row) throw new Error('missing');
    row.j14_free_pending = true;
    expect(toJobCard(row).j14_free_pending).toBe(true);
    expect((await getJobCard(memCtx(), db, created.id)).j14_free_pending).toBe(true);
  });
});
