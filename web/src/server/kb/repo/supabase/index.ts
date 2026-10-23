import type { SupabaseClient } from '@supabase/supabase-js';
import { getServiceClient, getUserClient } from '@/server/db/supabase';
import { registerDepsFactory, systemClock } from '../../context';
import type { Repo } from '../types';
import { ENTRY_METHODS, SupabaseEntriesRepo } from './entries';
import type { EntriesRepo } from './entries';

export { resetConfigCache } from './base';
export { ENTRY_METHODS, SupabaseEntriesRepo } from './entries';
export { SupabaseCoreRepo } from './core';
export type { EntriesRepo, EntryMethod } from './entries';

/** 条目以外的方法（spaces/categories/profile/quota/config/events/onboarding），C2b 提供实现。 */
export type RestRepo = Omit<Repo, keyof EntriesRepo>;
export type RestRepoFactory = (
  userDb: SupabaseClient | null,
  svc: SupabaseClient,
  now?: () => number,
) => RestRepo;

const isEntryMethod = (p: PropertyKey): boolean =>
  (ENTRY_METHODS as readonly PropertyKey[]).includes(p);

/** 组合按资源拆开的 Repo 类：条目方法走 entries，其余走 rest；方法绑定到各自实例。 */
export function composeRepo(entries: EntriesRepo, rest: RestRepo): Repo {
  return new Proxy(rest as Repo, {
    get(target, p) {
      const owner: object = isEntryMethod(p) ? entries : target;
      const v: unknown = Reflect.get(owner, p);
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(owner) : v;
    },
  });
}

/** Supabase Auth 校验 access_token（service 客户端调用 auth.getUser，不信任 JWT 自解析）。 */
export function supabaseTokenVerifier(svc: SupabaseClient) {
  return {
    async verify(token: string): Promise<string | null> {
      const { data, error } = await svc.auth.getUser(token);
      return error || !data.user ? null : data.user.id;
    },
  };
}

/** 注册默认 Supabase 依赖工厂（C2b 调用：registerSupabaseDeps((u, s, n) => new SupabaseCoreRepo(u, s, n))）。 */
export function registerSupabaseDeps(makeRest: RestRepoFactory): void {
  registerDepsFactory((req) => {
    const svc = getServiceClient();
    const userDb = req ? getUserClient(req) : null;
    return {
      repo: composeRepo(new SupabaseEntriesRepo(userDb, svc), makeRest(userDb, svc)),
      clock: systemClock,
      tokens: supabaseTokenVerifier(svc),
      // TODO(L1): 换成 src/server/http/rate-limit.ts 的 rateLimit（L1 交付前不限流放行）。
      rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
    };
  });
}
