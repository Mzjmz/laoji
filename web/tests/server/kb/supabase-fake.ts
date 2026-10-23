import type { SupabaseClient } from '@supabase/supabase-js';

export type Res = { data?: unknown; error?: { code: string } | null; count?: number };
/** 极简 PostgREST 替身：记录调用链，按 from(table)/rpc(fn) 返回预设结果。 */
export function fake(results: Record<string, Res | (() => Res)>) {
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
