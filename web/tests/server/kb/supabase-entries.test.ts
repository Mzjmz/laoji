import { afterEach, describe, expect, it } from 'vitest';
import { getDeps, registerDepsFactory } from '@/server/kb/context';
import { MockEmbedder } from '@/server/kb/embed';
import { MockLlm } from '@/server/kb/llm';
import {
  ENTRY_METHODS,
  SupabaseEntriesRepo,
  composeRepo,
  registerSupabaseDeps,
  supabaseTokenVerifier,
} from '@/server/kb/repo/supabase';
import type { RestRepo } from '@/server/kb/repo/supabase';
import { fake } from './supabase-fake';

/** 0009 的业务码在 P0001 的 message 里。 */
const p0001 = (message: string) =>
  ({ error: { code: 'P0001', message } }) as { error: { code: string } };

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
const repoOf = (u: ReturnType<typeof fake>) => new SupabaseEntriesRepo(u.client, fake({}).client);

afterEach(() => registerDepsFactory(null));

describe('SupabaseEntriesRepo', () => {
  it('上限：有 max 走 entry_insert_capped RPC，返回 null 视为超限', async () => {
    const u = fake({ 'rpc:entry_insert_capped': { data: null } });
    expect(await repoOf(u).insertEntryCapped(row, 5)).toBe('limit_exceeded');
    expect(u.log).toContain(`rpc:entry_insert_capped:${JSON.stringify({ p_row: row })}`);
    expect(u.log.some((l) => l.includes('p_max'))).toBe(false);
  });
  it('entry_insert_capped：成功返回行；ENTRIES_LIMIT 映射 LIMIT_EXCEEDED', async () => {
    const ok = fake({ 'rpc:entry_insert_capped': { data: { id: 'e1' } } });
    expect(await repoOf(ok).insertEntryCapped(row, 5)).toEqual({ id: 'e1' });
    const limited = fake({ 'rpc:entry_insert_capped': p0001('ENTRIES_LIMIT') });
    await expect(repoOf(limited).insertEntryCapped(row, 5)).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
      message: '最多 5 条条目',
      details: { resource: 'entry', limit: 5 },
    });
    expect(limited.log).toContain(`rpc:entry_insert_capped:${JSON.stringify({ p_row: row })}`);
  });
  it('entry_insert_capped：NOT_FOUND / VALIDATION_ERROR', async () => {
    const run = (message: string) =>
      repoOf(fake({ 'rpc:entry_insert_capped': p0001(message) })).insertEntryCapped(row, 5);
    await expect(run('NOT_FOUND')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: '内容不存在或已删除',
    });
    await expect(run('VALIDATION_ERROR')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: '参数不正确',
    });
  });
  it('entries_max=null（未配置/读不到）→ 不限制，直接 insert，不调 RPC', async () => {
    const u = fake({ entry: { data: { id: 'e1' } } });
    expect(await repoOf(u).insertEntryCapped(row, null)).toEqual({ id: 'e1' });
    expect(u.log.some((l) => l.startsWith('entry.insert'))).toBe(true);
    expect(u.log.some((l) => l.startsWith('rpc:'))).toBe(false);
  });
  it('乐观锁：按 version 条件更新并 +1；无行返回 null', async () => {
    const u = fake({ entry: { data: null } });
    expect(await repoOf(u).updateEntry('u1', 'e1', 3, { title: 'x' })).toBeNull();
    expect(u.log).toContain('entry.update([{"title":"x","version":4}])');
    expect(u.log).toContain('entry.eq(["version",3])');
  });
  it('游标值加引号转义，防 PostgREST 注入', async () => {
    const u = fake({ entry: { data: [] } });
    await repoOf(u).listEntries('u1', {
      sort: 'title_asc',
      limit: 3,
      after: { key: 'a,"b"', id: '00000000-0000-4000-8000-000000000000' },
    });
    expect(u.log.find((l) => l.startsWith('entry.or'))).toContain(
      'title.gt.\\"a,\\\\\\"b\\\\\\"\\"',
    );
  });
  it('其他 DB 错误只带 code；没有用户客户端时报错', async () => {
    const e = repoOf(fake({ entry: { data: null, error: { code: '42501' } } }));
    await expect(e.getEntry('u1', 'e1')).rejects.toThrow('db error 42501');
    await expect(
      new SupabaseEntriesRepo(null, fake({}).client).getEntry('u1', 'e1'),
    ).rejects.toThrow('user client required');
  });
});

describe('composeRepo / registerSupabaseDeps', () => {
  const rest = { getProfile: async () => null } as unknown as RestRepo;
  it('条目方法走 entries 实例，其余走 rest，且 this 绑定正确', async () => {
    const u = fake({ entry: { data: { id: 'e1' } } });
    const repo = composeRepo(repoOf(u), rest);
    expect(await repo.getEntry('u1', 'e1')).toEqual({ id: 'e1' });
    expect(await repo.getProfile('u1')).toBeNull();
    expect(ENTRY_METHODS).toContain('listEntries');
  });
  it('注册后 getDeps 走 Supabase 工厂；缺环境变量时转 INTERNAL_ERROR', () => {
    registerSupabaseDeps(() => rest, new MockEmbedder(), new MockLlm());
    expect(() => getDeps()).toThrow(expect.objectContaining({ code: 'INTERNAL_ERROR' }));
  });
  it('token 校验走 auth.getUser', async () => {
    const v = supabaseTokenVerifier(fake({}).client);
    expect(await v.verify('good')).toBe('u1');
    expect(await v.verify('bad')).toBeNull();
  });
});

describe('search_entries_with_total / embedding', () => {
  const scored = { entry_id: 'e1', kw_score: 0.5, vec_score: 0.2, score: 0.32 };
  const hit = [{ ...scored, total: 9 }];
  const q = {
    query: 'q',
    mode: 'hybrid' as const,
    sort: 'relevance' as const,
    offset: 2,
    limit: 5,
    space_ids: ['s1'],
    category_ids: ['c1'],
    query_vec: [0.1],
    model: 'xai:v1@1024',
  };
  const RPC = 'rpc:search_entries_with_total:';
  const rpcArgs = (log: string[]) => {
    const line = log.find((l) => l.startsWith(RPC));
    return JSON.parse(line!.slice(RPC.length)) as Record<string, unknown>;
  };

  it('RPC 名与 0011 参数；空过滤为 null；total 取返回列', async () => {
    const u = fake({ 'rpc:search_entries_with_total': { data: hit } });
    expect(await repoOf(u).searchEntries('u1', q)).toEqual({ hits: [scored], total: 9 });
    expect(u.log.some((l) => l.startsWith(RPC))).toBe(true);
    expect(u.log.some((l) => l.startsWith('rpc:search_entries:'))).toBe(false);
    expect(rpcArgs(u.log)).toEqual({
      p_query: 'q',
      p_query_vec: [0.1],
      p_model: 'xai:v1@1024',
      p_space_ids: ['s1'],
      p_category_ids: ['c1'],
      p_limit: 5,
      p_offset: 2,
    });
    const kw = fake({ 'rpc:search_entries_with_total': { data: hit } });
    await repoOf(kw).searchEntries('u1', {
      ...q,
      mode: 'keyword',
      query_vec: null,
      space_ids: [],
      category_ids: [],
    });
    const arg2 = rpcArgs(kw.log);
    expect(arg2.p_query_vec).toBeNull();
    expect(arg2.p_space_ids).toBeNull();
    expect(arg2.p_category_ids).toBeNull();
  });

  it('空结果 total 为 0；mode 过滤不改写 total', async () => {
    const empty = fake({ 'rpc:search_entries_with_total': { data: [] } });
    expect(await repoOf(empty).searchEntries('u1', q)).toEqual({ hits: [], total: 0 });
    const mixed = [
      { entry_id: 'e1', kw_score: 0.5, vec_score: 0, score: 0.2, total: '4' },
      { entry_id: 'e2', kw_score: 0, vec_score: 0.8, score: 0.48, total: '4' },
    ];
    const sem = fake({ 'rpc:search_entries_with_total': { data: mixed } });
    expect(await repoOf(sem).searchEntries('u1', { ...q, mode: 'semantic' })).toEqual({
      hits: [{ entry_id: 'e2', kw_score: 0, vec_score: 0.8, score: 0.48 }],
      total: 4,
    });
  });

  it('upsert 走 service_role；失败累加 retry，成功不写 retry', async () => {
    const user = fake({});
    const svc = fake({ entry_embedding: { data: null } });
    await new SupabaseEntriesRepo(user.client, svc.client).upsertEmbedding({
      entry_id: 'e1',
      chunk_index: 0,
      user_id: 'u1',
      space_id: 's',
      chunk_text: 't',
      model: 'xai:v1@1024',
      embedding: [0.5],
    });
    expect(svc.log[0]).toBe('from:entry_embedding');
    expect(svc.log.some((l) => l.startsWith('entry_embedding.upsert'))).toBe(true);
    expect(JSON.stringify(user.log)).not.toContain('entry_embedding');
    const failed = fake({ entry: { data: { id: 'e1', embedding_retry: 2 } } });
    await repoOf(failed).setEmbeddingStatus('u1', 'e1', 'failed', 1);
    expect(failed.log.some((l) => l.includes('"embedding_retry":3'))).toBe(true);
    const done = fake({ entry: { data: { id: 'e1' } } });
    await repoOf(done).setEmbeddingStatus('u1', 'e1', 'done');
    expect(done.log.some((l) => l.includes('embedding_retry'))).toBe(false);
    const retry = fake({ entry: { data: { embedding_retry: 2 } } });
    expect(await repoOf(retry).getEmbeddingRetry('u1', 'e1')).toBe(2);
    const miss = fake({ entry: { data: null } });
    expect(await repoOf(miss).getEmbeddingRetry('u1', 'gone')).toBeNull();
  });

  it('无用户客户端时向量状态走 service_role', async () => {
    const svc = fake({ entry: { data: { id: 'e1', embedding_retry: 1 } } });
    const repo = new SupabaseEntriesRepo(null, svc.client);
    await repo.setEmbeddingStatus('u1', 'e1', 'failed', 1);
    expect(svc.log.some((l) => l.includes('"embedding_retry":2'))).toBe(true);
    expect(await repo.getEmbeddingRetry('u1', 'e1')).toBe(1);
  });
});
