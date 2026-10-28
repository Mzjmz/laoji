/**
 * 0009 已在 main。三条路由经 SupabaseCoreRepo 打到对应 RPC，行为不变。
 * 内存 Repo 不发 RPC，所以这里用查询替身记下 rpc()。
 * DELETE /categories/{id} mode=move → category_delete_move（AC-04-2；读书空间分类同样可迁，PRD F03）。
 * PUT /spaces/{id}/categories/order → category_reorder（读书空间也可排，PRD F03）。
 * DELETE /spaces/{id} → space_soft_delete；读书系统空间在进 RPC 前 403（AC-04-4）。
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as catR from '@/app/api/v1/categories/[categoryId]/route';
import * as orderR from '@/app/api/v1/spaces/[spaceId]/categories/order/route';
import * as spR from '@/app/api/v1/spaces/[spaceId]/route';
import { setDeps } from '@/server/kb/context';
import { MockEmbedder } from '@/server/kb/embed';
import { MockLlm } from '@/server/kb/llm';
import { composeRepo } from '@/server/kb/repo/supabase';
import { SupabaseCoreRepo } from '@/server/kb/repo/supabase/core';
import { SupabaseEntriesRepo } from '@/server/kb/repo/supabase/entries';
import type { CategoryRow, ProfileRow, SpaceRow } from '@/server/kb/repo/types';
import { UID, clock } from './helpers';
import { TOKEN, call } from './route-helpers';
import { fake } from './supabase-fake';

const READ = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CUSTOM = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const CAT_A = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CAT_B = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const NOW = '2026-10-28T00:00:00.000Z';

const profile: ProfileRow = {
  id: UID,
  email: 'a@example.com',
  nickname: null,
  avatar_url: null,
  avatar_file_id: null,
  target_roles: [],
  onboarded: true,
  status: 'active',
  created_at: NOW,
};

function spaceRow(id: string, name: string, isSystem: boolean): SpaceRow {
  return {
    id,
    user_id: UID,
    name,
    type: isSystem ? 'reading' : 'custom',
    role_key: null,
    description: null,
    icon: null,
    sort: 0,
    is_system: isSystem,
    created_at: NOW,
    updated_at: NOW,
    deleted_at: null,
  };
}

function categoryRow(id: string, spaceId: string, name: string, sort: number): CategoryRow {
  return {
    id,
    space_id: spaceId,
    user_id: UID,
    parent_id: null,
    name,
    sort,
    created_at: NOW,
    updated_at: NOW,
    deleted_at: null,
  };
}

/** 当前这条查询链上最后一次 eq(field)，替身不区分过滤器，靠调用日志还原。 */
function lastEq(log: string[], table: string, field: string): string | undefined {
  const prefix = `${table}.eq(`;
  for (let i = log.length - 1; i >= 0; i -= 1) {
    const line = log[i];
    if (!line?.startsWith(prefix)) continue;
    const args = JSON.parse(line.slice(prefix.length, -1)) as unknown;
    if (Array.isArray(args) && args[0] === field && typeof args[1] === 'string') return args[1];
  }
  return undefined;
}

function rpcLine(fn: string, args: Record<string, unknown>) {
  return `rpc:${fn}:${JSON.stringify(args)}`;
}

function mount(opts: {
  spaces: SpaceRow[];
  categories: CategoryRow[];
  entryCountByCategory: Record<string, number>;
}) {
  const bag: { log: string[] } = { log: [] };
  const user = fake({
    profile: { data: profile },
    space: () => {
      const id = lastEq(bag.log, 'space', 'id');
      return { data: opts.spaces.find((s) => s.id === id) ?? null };
    },
    category: () => {
      const id = lastEq(bag.log, 'category', 'id');
      return { data: opts.categories.find((c) => c.id === id) ?? null };
    },
    entry: () => {
      const id = lastEq(bag.log, 'entry', 'category_id');
      return { data: null, count: id ? (opts.entryCountByCategory[id] ?? 0) : 0 };
    },
    'rpc:category_delete_move': { data: 1 },
    'rpc:category_reorder': { data: true },
    'rpc:space_soft_delete': { data: null },
  });
  bag.log = user.log;
  const svc = fake({});
  setDeps({
    repo: composeRepo(
      new SupabaseEntriesRepo(user.client, svc.client),
      new SupabaseCoreRepo(user.client, svc.client),
    ),
    clock,
    embedder: new MockEmbedder(),
    llm: new MockLlm(),
    tokens: { verify: async (t) => (t === TOKEN ? UID : null) },
    rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
  });
  return user;
}

const readingCats = [categoryRow(CAT_A, READ, '书摘', 0), categoryRow(CAT_B, READ, '笔记', 1)];

afterEach(() => setDeps(null));

describe('0009 路由 RPC', () => {
  it('AC-04-2 F03 读书空间有条目的分类 DELETE mode=move 调用 category_delete_move', async () => {
    const user = mount({
      spaces: [spaceRow(READ, '读书', true)],
      categories: readingCats,
      entryCountByCategory: { [CAT_A]: 1 },
    });
    const r = await call(catR.DELETE, 'DELETE', {
      params: { categoryId: CAT_A },
      body: { mode: 'move', target_category_id: CAT_B },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(204);
    expect(user.log).toContain(
      rpcLine('category_delete_move', { p_category: CAT_A, p_target: CAT_B }),
    );
  });

  it('F03 读书空间 PUT /categories/order 调用 category_reorder', async () => {
    const user = mount({
      spaces: [spaceRow(READ, '读书', true)],
      categories: readingCats,
      entryCountByCategory: {},
    });
    const r = await call(orderR.PUT, 'PUT', {
      params: { spaceId: READ },
      body: { category_ids: [CAT_B, CAT_A] },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(204);
    expect(user.log).toContain(
      rpcLine('category_reorder', { p_space: READ, p_ids: [CAT_B, CAT_A] }),
    );
  });

  it('DELETE 自定义空间调用 space_soft_delete', async () => {
    const user = mount({
      spaces: [spaceRow(CUSTOM, '数据仓库', false)],
      categories: [],
      entryCountByCategory: {},
    });
    const r = await call(spR.DELETE, 'DELETE', {
      params: { spaceId: CUSTOM },
      body: { confirm_name: '数据仓库' },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(204);
    expect(user.log).toContain(rpcLine('space_soft_delete', { p_space: CUSTOM }));
  });

  it('AC-04-4 读书系统空间 DELETE 返回 403 且不调用 space_soft_delete', async () => {
    const user = mount({
      spaces: [spaceRow(READ, '读书', true)],
      categories: readingCats,
      entryCountByCategory: {},
    });
    const r = await call(spR.DELETE, 'DELETE', {
      params: { spaceId: READ },
      body: { confirm_name: '读书' },
    });
    expect(r.status).toBe(403);
    expect(r.body).toMatchObject({ code: 'FORBIDDEN' });
    expect(user.log.some((line) => line.startsWith('rpc:space_soft_delete'))).toBe(false);
  });
});
