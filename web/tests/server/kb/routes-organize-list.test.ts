import { describe, expect, it } from 'vitest';
import * as confirmR from '@/app/api/v1/organize/[taskId]/confirm/route';
import * as organizeR from '@/app/api/v1/organize/route';
import { listUnconfirmedOrganize } from '@/server/kb/services/organize';
import { createCategory, createSpace } from '@/server/kb/services/spaces';
import { OTHER, UID, memCtx } from './helpers';
import { call, installMemDeps } from './route-helpers';

const st = installMemDeps();
let n = 0;

function post(body: unknown) {
  return call(organizeR.POST, 'POST', { body });
}
function list(token?: string | null) {
  return call(organizeR.GET, 'GET', token === undefined ? {} : { token });
}

async function place(userId = UID) {
  n += 1;
  const ctx = memCtx(st.repo, userId, st.embedder, st.llm);
  const sp = await createSpace(ctx, { name: `空间${n}` });
  const cat = await createCategory(ctx, sp.id, { name: '分类' });
  return { ctx, sp, cat };
}

describe('GET /organize 未确认整理', () => {
  it('本人列表带回未确认任务和原文，确认后不再出现', async () => {
    const { sp, cat } = await place();
    const created = await post({
      source: { text: '关页前的原文' },
      space_id: sp.id,
      category_id: cat.id,
    });
    expect(created.status).toBe(200);
    const taskId = String(created.body?.task_id);
    const listed = await list();
    expect(listed.status).toBe(200);
    expect(listed.body).toMatchObject({
      items: [
        {
          task_id: taskId,
          original_text: '关页前的原文',
          space_id: sp.id,
          category_id: cat.id,
          allow_split: true,
          source: { text: '关页前的原文' },
        },
      ],
    });
    const items = (listed.body?.items ?? []) as { items?: unknown[] }[];
    expect(items[0]?.items).toHaveLength(1);

    const saved = await call(confirmR.POST, 'POST', {
      params: { taskId },
      body: { items: [{ title: '关页前的原文', category_id: cat.id }] },
    });
    expect(saved.status).toBe(201);
    expect((await list()).body).toEqual({ items: [] });
  });

  it('未登录 401；失败任务不列出', async () => {
    expect((await list(null)).status).toBe(401);
    const created = await post({ source: { text: '还没成功' } });
    expect(created.status).toBe(200);
    st.repo.tasks[0]!.status = 'failed';
    expect((await list()).body).toEqual({ items: [] });
  });

  it('另一位用户看不到这条任务和原文', async () => {
    const created = await post({ source: { text: '只有我能看' } });
    expect(created.status).toBe(200);
    const taskId = String(created.body?.task_id);
    await st.repo.insertOrganizeTask({
      user_id: OTHER,
      type: 'organize',
      input_ref: { source: { text: '他人原文' }, allow_split: true },
      output: {
        original_text: '他人原文',
        items: [{ title: '他人标题' }],
        duplicates: [],
        confirmed: false,
      },
      model: null,
    });
    const own = await listUnconfirmedOrganize(memCtx(st.repo, UID, st.embedder, st.llm));
    const other = await listUnconfirmedOrganize(memCtx(st.repo, OTHER, st.embedder, st.llm));
    expect(own.items.map((item) => item.task_id)).toEqual([taskId]);
    expect(JSON.stringify(own)).not.toContain('他人原文');
    expect(other.items.map((item) => item.original_text)).toEqual(['他人原文']);
    expect(JSON.stringify(other)).not.toContain('只有我能看');
    expect(await st.repo.getOrganizeTask(OTHER, taskId)).toBeNull();
  });

  it('别人的空间或分类不能记到自己的任务上', async () => {
    const foreign = await place(OTHER);
    const denied = await post({
      source: { text: '越权分类' },
      space_id: foreign.sp.id,
      category_id: foreign.cat.id,
    });
    expect(denied.status).toBe(400);
    expect(denied.body).toMatchObject({ details: { field: 'category_id', reason: 'not_found' } });
    expect(st.llm.calls).toBe(0);
    expect(st.repo.tasks).toHaveLength(0);

    const { sp } = await place();
    const { cat } = await place();
    const mismatch = await post({
      source: { text: '分类不在空间里' },
      space_id: sp.id,
      category_id: cat.id,
    });
    expect(mismatch.body).toMatchObject({
      details: { field: 'category_id', reason: 'not_in_space' },
    });
    expect(st.llm.calls).toBe(0);
  });
});
