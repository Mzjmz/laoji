import { afterEach, beforeEach } from 'vitest';
import { setDeps } from '@/server/kb/context';
import { MockEmbedder } from '@/server/kb/embed';
import { MockLlm } from '@/server/kb/llm';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { clock, memCtx } from './helpers';

export const TOKEN = 'tok-u1';

/** 路由测试：setDeps 注入内存 Repo；Bearer TOKEN 对应 helpers.UID；限流替身可控。 */
export function installMemDeps() {
  const st = {
    repo: new MemoryRepo(),
    limited: new Set<string>(),
    keys: [] as string[],
    embedder: new MockEmbedder(),
    llm: new MockLlm(),
  };
  beforeEach(() => {
    st.repo = memCtx().repo;
    st.embedder = new MockEmbedder();
    st.llm = new MockLlm();
    st.limited.clear();
    st.keys.length = 0;
    setDeps({
      repo: st.repo,
      clock,
      embedder: st.embedder,
      llm: st.llm,
      tokens: { verify: async (t) => (t === TOKEN ? memCtx(st.repo).userId : null) },
      rateLimit: async ({ key }) => {
        st.keys.push(key);
        return st.limited.has(key)
          ? { ok: false, retryAfterSec: 7 }
          : { ok: true, retryAfterSec: 0 };
      },
    });
  });
  afterEach(() => setDeps(null));
  return st;
}

type Handler<P> = (req: Request, ctx: { params: Promise<P> }) => Promise<Response>;
/** 调用 route handler，返回 { status, body }（body 为 JSON 或 null）。 */
export async function call<P extends Record<string, string>>(
  h: Handler<P>,
  method: string,
  o: {
    path?: string;
    body?: unknown;
    params?: P;
    token?: string | null;
    headers?: Record<string, string>;
  } = {},
) {
  const headers: Record<string, string> = { ...(o.headers ?? {}) };
  if (o.token !== null) headers.authorization = `Bearer ${o.token ?? TOKEN}`;
  const req = new Request(`http://x${o.path ?? '/'}`, {
    method,
    headers,
    body: o.body === undefined ? undefined : JSON.stringify(o.body),
  });
  const res = await h(req, { params: Promise.resolve((o.params ?? {}) as P) });
  const text = await res.text();
  const ctype = res.headers.get('content-type') ?? '';
  return {
    status: res.status,
    headers: res.headers,
    body:
      text && ctype.includes('application/json')
        ? (JSON.parse(text) as Record<string, unknown>)
        : null,
    text,
  };
}
