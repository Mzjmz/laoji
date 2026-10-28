import { afterEach, describe, expect, it, vi } from 'vitest';
import * as catR from '@/app/api/v1/spaces/[spaceId]/categories/route';
import * as entR from '@/app/api/v1/entries/route';
import * as confirmR from '@/app/api/v1/organize/[taskId]/confirm/route';
import * as organizeR from '@/app/api/v1/organize/route';
import * as spacesR from '@/app/api/v1/spaces/route';
import { UID } from './helpers';
import { call, installMemDeps } from './route-helpers';

const st = installMemDeps();
const MISSING = '44444444-4444-4444-8444-444444444444';
const SECRET = 'ZSECRETZ';

function of(name: string) {
  return st.repo.events.filter((e) => e.name === name);
}
function wipe() {
  st.repo.events.length = 0;
}
function noSecret() {
  expect(JSON.stringify(st.repo.events)).not.toContain(SECRET);
}

describe('知识库写入埋点', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('space_create 成功记一次 type 与 success，失败再记一次且不含名称', async () => {
    const ok = await call(spacesR.POST, 'POST', {
      body: { name: SECRET, type: 'role', description: SECRET },
    });
    expect(ok.status).toBe(201);
    expect(of('space_create')).toEqual([
      expect.objectContaining({
        user_id: UID,
        name: 'space_create',
        props: { type: 'role' },
      }),
    ]);
    wipe();
    const again = await call(spacesR.POST, 'POST', { body: { name: SECRET, type: 'role' } });
    expect(again.status).toBe(409);
    expect(of('space_create')).toEqual([
      expect.objectContaining({ props: { type: 'role' } }),
    ]);
    noSecret();
  });

  it('category_create 记所在空间的 type；空间不存在时失败记一条且不含分类名', async () => {
    const sp = await call(spacesR.POST, 'POST', { body: { name: '库', type: 'custom' } });
    wipe();
    const ok = await call(catR.POST, 'POST', {
      params: { spaceId: String(sp.body?.id) },
      body: { name: SECRET },
    });
    expect(ok.status).toBe(201);
    expect(of('category_create')).toEqual([
      expect.objectContaining({
        user_id: UID,
        props: { type: 'custom' },
      }),
    ]);
    wipe();
    const missing = await call(catR.POST, 'POST', {
      params: { spaceId: MISSING },
      body: { name: SECRET },
    });
    expect(missing.status).toBe(404);
    expect(of('category_create')).toEqual([expect.objectContaining({ props: {} })]);
    noSecret();
  });

  it('entry_create 成功记 source_type，超上限失败记 success=false，不含标题和正文', async () => {
    const sp = await call(spacesR.POST, 'POST', { body: { name: '库' } });
    const cat = await call(catR.POST, 'POST', {
      params: { spaceId: String(sp.body?.id) },
      body: { name: '分类' },
    });
    wipe();
    const ok = await call(entR.POST, 'POST', {
      body: {
        title: SECRET,
        content_md: SECRET,
        question: SECRET,
        category_id: cat.body?.id,
        source_type: 'paste',
      },
    });
    expect(ok.status).toBe(201);
    expect(of('entry_create')).toEqual([
      expect.objectContaining({
        user_id: UID,
        props: { source_type: 'paste', success: true, duration_ms: 0 },
      }),
    ]);
    wipe();
    st.repo.entriesMax = 1;
    const limited = await call(entR.POST, 'POST', {
      body: { title: SECRET, content_md: SECRET, category_id: cat.body?.id },
    });
    expect(limited.status).toBe(409);
    expect(of('entry_create')).toEqual([
      expect.objectContaining({ props: { success: false, duration_ms: 0 } }),
    ]);
    noSecret();
  });

  it('entry_ai_organize 成功记拆条数，模型失败记一条且不含原文', async () => {
    const ok = await call(organizeR.POST, 'POST', {
      body: { source: { text: `${SECRET}\n\n第二段` }, allow_split: true },
    });
    expect(ok.status).toBe(200);
    expect(of('entry_ai_organize')).toEqual([
      expect.objectContaining({
        user_id: UID,
        props: {
          source_type: 'paste',
          split_count: 2,
          confirmed_count: 0,
          success: true,
          duration_ms: 0,
        },
      }),
    ]);
    expect(st.repo.entries).toHaveLength(0);
    wipe();
    st.llm.fault = 'upstream';
    const failed = await call(organizeR.POST, 'POST', { body: { source: { text: SECRET } } });
    expect(failed.status).toBe(502);
    expect(of('entry_ai_organize')).toEqual([
      expect.objectContaining({
        props: {
          source_type: 'paste',
          split_count: 0,
          confirmed_count: 0,
          success: false,
          duration_ms: 0,
        },
      }),
    ]);
    noSecret();
  });

  it('entry_confirm 成功记确认数，未知任务失败记一条且不含标题', async () => {
    const sp = await call(spacesR.POST, 'POST', { body: { name: '库' } });
    const cat = await call(catR.POST, 'POST', {
      params: { spaceId: String(sp.body?.id) },
      body: { name: '分类' },
    });
    const created = await call(organizeR.POST, 'POST', { body: { source: { text: SECRET } } });
    wipe();
    const ok = await call(confirmR.POST, 'POST', {
      params: { taskId: String(created.body?.task_id) },
      body: { items: [{ title: SECRET, content_md: SECRET, category_id: cat.body?.id }] },
    });
    expect(ok.status).toBe(201);
    expect(of('entry_confirm')).toEqual([
      expect.objectContaining({
        user_id: UID,
        props: {
          source_type: 'ai',
          split_count: 1,
          confirmed_count: 1,
          success: true,
          duration_ms: 0,
        },
      }),
    ]);
    expect(of('entry_create')).toEqual([]);
    wipe();
    const missing = await call(confirmR.POST, 'POST', {
      params: { taskId: MISSING },
      body: { items: [{ title: SECRET, category_id: cat.body?.id }] },
    });
    expect(missing.status).toBe(404);
    expect(of('entry_confirm')).toEqual([
      expect.objectContaining({ props: { success: false, duration_ms: 0 } }),
    ]);
    noSecret();
  });

  it('埋点写入失败不改变成功或失败的响应，日志只有事件名', async () => {
    st.repo.insertEvents = async () => {
      throw new Error(`db down ${SECRET}`);
    };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ok = await call(spacesR.POST, 'POST', { body: { name: SECRET, type: 'custom' } });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ name: SECRET });
    const dup = await call(spacesR.POST, 'POST', { body: { name: SECRET } });
    expect(dup.status).toBe(409);
    const logged = spy.mock.calls.flat().join('\n');
    expect(logged).toContain('EVENT_WRITE_FAILED');
    expect(logged).toContain('space_create');
    expect(logged).not.toContain(SECRET);
    expect(st.repo.events).toEqual([]);
  });
});
