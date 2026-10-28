import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

export type LocalDb = { url: string; anon: string; service: string };
export type Gate = { db: LocalDb; skip?: undefined } | { db?: undefined; skip: string };

/** 只认本机 URL。远程地址直接跳过，不发起连接。 */
export function gate(): Gate {
  const url = process.env.SUPABASE_URL?.trim() ?? '';
  const anon = process.env.SUPABASE_ANON_KEY?.trim() ?? '';
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? '';
  if (!url || !anon || !service) {
    return { skip: '跳过：没有本地 Supabase（缺少 SUPABASE_URL 或密钥）' };
  }
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch {
    return { skip: '跳过：SUPABASE_URL 无法解析，不连接' };
  }
  if (!LOCAL_HOSTS.has(host)) {
    return { skip: '跳过：SUPABASE_URL 不是本机，tests/db 不连接远程库' };
  }
  return { db: { url, anon, service } };
}

export function serviceClient(db: LocalDb): SupabaseClient {
  return createClient(db.url, db.service, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/** 登录后的这个客户端自己带会话。另建客户端会退回 anon，auth.uid() 为空。 */
export async function signIn(db: LocalDb, admin: SupabaseClient, label: string, id?: string) {
  const email = `${label}.${crypto.randomUUID()}@example.com`;
  const password = `Local-${crypto.randomUUID()}`;
  if (id) await admin.auth.admin.deleteUser(id);
  const created = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    ...(id ? { id } : {}),
  });
  if (created.error || !created.data.user) {
    throw new Error(`createUser ${created.error?.code ?? 'failed'}`);
  }
  const client = createClient(db.url, db.anon, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const signed = await client.auth.signInWithPassword({ email, password });
  if (signed.error || !signed.data.session)
    throw new Error(`signIn ${signed.error?.code ?? 'failed'}`);
  return { id: created.data.user.id, client };
}

type User = Awaited<ReturnType<typeof signIn>>;

export async function withUsers<T>(
  db: LocalDb,
  fn: (ctx: { admin: SupabaseClient; a: User; b: User }) => Promise<T>,
  ids?: { a?: string; b?: string },
): Promise<T> {
  const admin = serviceClient(db);
  const a = await signIn(db, admin, 'a', ids?.a);
  try {
    const b = await signIn(db, admin, 'b', ids?.b);
    try {
      return await fn({ admin, a, b });
    } finally {
      await admin.auth.admin.deleteUser(b.id);
    }
  } finally {
    await admin.auth.admin.deleteUser(a.id);
  }
}
