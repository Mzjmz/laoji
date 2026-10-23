import { beforeEach, describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { SupabaseRepo, resetConfigCache, supabaseTokenVerifier } from '@/server/kb/repo/supabase';
import { UniqueViolation } from '@/server/kb/repo/types';

type Res = { data?: unknown; error?: { code: string } | null; count?: number };
/** 极简 PostgREST 替身：记录调用链，按 from(table)/rpc(fn) 返回预设结果。 */
function fake(results: Record<string, Res | (() => Res)>) {
  const log: string[] = [];
  const builder = (name: string) => {
    const chain: Record<string, unknown> = {};
    const proxy: unknown = new Proxy(chain, {
      get(_t, prop: string) {
        if (prop === 'then') {
          const r = results[name];
          const v = typeof r === 'function' ? r() : (r ?? { data: null });
          return (ok: (x: unknown) => unknown) => ok({ error: null, ...v });
        }
        return (...args: unknown[]) => {
          log.push(`${name}.${prop}(${JSON.stringify(args)})`);
          return proxy;
        };
      },
    });
    return proxy;
  };
  const client = {
    from: (t: string) => {
      log.push(`from:${t}`);
      return builder(t);
    },
    rpc: (fn: string, args: unknown) => {
      log.push(`rpc:${fn}:${JSON.stringify(args)}`);
      return builder(`rpc:${fn}`);
    },
    auth: {
      getUser: async (t: string) =>
        t === 'good'
          ? { data: { user: { id: 'u1' } }, error: null }
          : { data: { user: null }, error: { message: 'x' } },
    },
  };
  return { client: client as unknown as SupabaseClient, log };
}

beforeEach(() => resetConfigCache());

describe('SupabaseRepo', () => {
  it('/config/public 60 秒缓存：60 秒内不重复查库，过期后重查', async () => {
    let t = 0;
    let hits = 0;
    const svc = fake({
      public_config: () => {
        hits++;
        return { data: [{ key: 'terms_version', value: 'v1' }] };
      },
      system_config: { data: { value: true } },
    });
    const repo = new SupabaseRepo(null, svc.client, () => t);
    expect(await repo.getPublicConfig()).toEqual({ terms_version: 'v1' });
    expect(await repo.getFeatureQuestionsEnabled()).toBe(true);
    t = 59_999;
    await repo.getPublicConfig();
    expect(hits).toBe(1);
    t = 60_000;
    await repo.getPublicConfig();
    expect(hits).toBe(2);
  });
  it('entries_max：数字原样返回；缺行或非数字返回 null（不限制）', async () => {
    expect(
      await new SupabaseRepo(
        null,
        fake({ system_config: { data: { value: 10000 } } }).client,
      ).getEntriesMax(),
    ).toBe(10000);
    expect(
      await new SupabaseRepo(null, fake({ system_config: { data: null } }).client).getEntriesMax(),
    ).toBeNull();
    expect(
      await new SupabaseRepo(
        null,
        fake({ system_config: { data: { value: 'x' } } }).client,
      ).getEntriesMax(),
    ).toBeNull();
  });
  it('唯一冲突 23505 → UniqueViolation；其他错误只带 code', async () => {
    const u = fake({ space: { data: null, error: { code: '23505' } } });
    const repo = new SupabaseRepo(u.client, fake({}).client);
    await expect(
      repo.insertSpace({
        user_id: 'u1',
        name: 'a',
        type: 'custom',
        role_key: null,
        description: null,
        icon: null,
        sort: 0,
        is_system: false,
      }),
    ).rejects.toBeInstanceOf(UniqueViolation);
    const e = new SupabaseRepo(
      fake({ space: { data: null, error: { code: '42501' } } }).client,
      fake({}).client,
    );
    await expect(e.listSpaces('u1')).rejects.toThrow('db error 42501');
  });
  it('分类排序走 category_reorder RPC（原子）', async () => {
    const u = fake({ 'rpc:category_reorder': { data: true } });
    expect(
      await new SupabaseRepo(u.client, fake({}).client).reorderCategories('u1', 's1', ['a', 'b']),
    ).toBe(true);
    expect(u.log).toContain('rpc:category_reorder:{"p_space":"s1","p_ids":["a","b"]}');
  });
  it('条目上限：有 max 走 entry_insert_capped RPC，返回 null 视为超限；max=null 直接 insert', async () => {
    const row = {
      user_id: 'u1',
      space_id: 's',
      category_id: 'c',
      title: 't',
      question: null,
      key_points: [],
      content_md: null,
      tags: [],
      difficulty: null,
      source_type: 'manual' as const,
      source_ref_id: null,
      status: 'draft' as const,
    };
    const u = fake({ 'rpc:entry_insert_capped': { data: null }, entry: { data: { id: 'e1' } } });
    const repo = new SupabaseRepo(u.client, fake({}).client);
    expect(await repo.insertEntryCapped(row, 5)).toBe('limit_exceeded');
    expect(await repo.insertEntryCapped(row, null)).toEqual({ id: 'e1' });
    expect(u.log.some((l) => l.startsWith('entry.insert'))).toBe(true);
  });
  it('乐观锁：按 version 条件更新并 +1；无行返回 null', async () => {
    const u = fake({ entry: { data: null } });
    expect(
      await new SupabaseRepo(u.client, fake({}).client).updateEntry('u1', 'e1', 3, { title: 'x' }),
    ).toBeNull();
    expect(u.log).toContain('entry.update([{"title":"x","version":4}])');
    expect(u.log).toContain('entry.eq(["version",3])');
  });
  it('游标值加引号转义，防 PostgREST 注入', async () => {
    const u = fake({ entry: { data: [] } });
    await new SupabaseRepo(u.client, fake({}).client).listEntries('u1', {
      sort: 'title_asc',
      limit: 3,
      after: { key: 'a,"b"', id: '00000000-0000-4000-8000-000000000000' },
    });
    expect(u.log.find((l) => l.startsWith('entry.or'))).toContain(
      'title.gt.\\"a,\\\\\\"b\\\\\\"\\"',
    );
  });
  it('需要用户身份的方法没有用户客户端时报错', async () => {
    await expect(new SupabaseRepo(null, fake({}).client).listSpaces('u1')).rejects.toThrow(
      'user client required',
    );
  });
  it('token 校验走 auth.getUser', async () => {
    const v = supabaseTokenVerifier(fake({}).client);
    expect(await v.verify('good')).toBe('u1');
    expect(await v.verify('bad')).toBeNull();
  });
});
