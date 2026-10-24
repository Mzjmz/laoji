import { describe, expect, it } from 'vitest';
import * as confirmR from '@/app/api/v1/organize/[taskId]/confirm/route';
import * as organizeR from '@/app/api/v1/organize/route';
import { createEntry } from '@/server/kb/services/entries';
import { createCategory, createSpace } from '@/server/kb/services/spaces';
import { UID, memCtx } from './helpers';
import { call, installMemDeps } from './route-helpers';

const st = installMemDeps();
const MISSING = '44444444-4444-4444-8444-444444444444';
let n = 0;

function post(
  body: unknown,
  extra: { token?: string | null; path?: string; headers?: Record<string, string> } = {},
) {
  return call(organizeR.POST, 'POST', { body, ...extra });
}

async function place() {
  n += 1;
  const ctx = memCtx(st.repo, UID, st.embedder, st.llm);
  const sp = await createSpace(ctx, { name: `空间${n}` });
  const cat = await createCategory(ctx, sp.id, { name: '分类' });
  return { ctx, sp, cat };
}

describe('POST /organize/{taskId}/confirm', () => {
  it('未知任务 404，未完成 409，条目上限 409 且保持未确认', async () => {
    expect(
      (await call(confirmR.POST, 'POST', { params: { taskId: 'nope' }, body: { items: [] } }))
        .status,
    ).toBe(400);
    expect(
      (await call(confirmR.POST, 'POST', { params: { taskId: MISSING }, body: { items: [{}] } }))
        .status,
    ).toBe(404);
    const created = await post({ source: { text: '待确认' } });
    const taskId = String(created.body?.task_id);
    const task = st.repo.tasks[0]!;
    task.status = 'running';
    const early = await call(confirmR.POST, 'POST', {
      params: { taskId },
      body: { items: [{ title: '待确认' }] },
    });
    expect(early.status).toBe(409);
    expect(early.body).toMatchObject({ details: { reason: 'task_not_ready' } });
    task.status = 'succeeded';
    const { cat } = await place();
    st.repo.entriesMax = 1;
    await createEntry(memCtx(st.repo, UID, st.embedder, st.llm), {
      title: '已占坑',
      category_id: cat.id,
      status: 'active',
    });
    const limited = await call(confirmR.POST, 'POST', {
      params: { taskId },
      body: { items: [{ title: '待确认', category_id: cat.id }] },
    });
    expect(limited.status).toBe(409);
    expect(limited.body).toMatchObject({
      code: 'LIMIT_EXCEEDED',
      details: { resource: 'entry', limit: 1 },
    });
    expect(task.output.confirmed).toBe(false);
    expect(
      (await call(confirmR.POST, 'POST', { params: { taskId }, body: { items: [] } })).body,
    ).toMatchObject({
      details: { field: 'items', reason: 'min_items_1' },
    });
    const tooMany = await call(confirmR.POST, 'POST', {
      params: { taskId },
      body: { items: Array.from({ length: 21 }, () => ({ title: 'x' })) },
    });
    expect(tooMany.body).toMatchObject({ details: { reason: 'max_items_20' } });
  });

  it('replace_entry_id 原地更新，不新增条目', async () => {
    const { ctx, cat } = await place();
    const existing = await createEntry(ctx, {
      title: '旧标题',
      category_id: cat.id,
      status: 'active',
      content_md: '旧',
    });
    const created = await post({ source: { text: '新标题' } });
    const saved = await call(confirmR.POST, 'POST', {
      params: { taskId: String(created.body?.task_id) },
      body: {
        replace_entry_id: existing.id,
        items: [{ title: '新标题', content_md: '改过' }],
      },
    });
    expect(saved.status).toBe(201);
    const rows = saved.body as unknown as { id: string; title: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: existing.id, title: '新标题' });
    expect(st.repo.entries.filter((e) => !e.deleted_at)).toHaveLength(1);
    const other = await post({ source: { text: '另一条' } });
    const missing = await call(confirmR.POST, 'POST', {
      params: { taskId: String(other.body?.task_id) },
      body: { replace_entry_id: MISSING, items: [{ title: '另一条' }] },
    });
    expect(missing.status).toBe(404);
  });
});
