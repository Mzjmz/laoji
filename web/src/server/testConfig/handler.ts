import { isTestConfigKey, normalizeValue, TEST_CONFIG_KEY_LIST } from './keys.js';
import { USER_SCOPE_TTL_MS, type TestConfigStore } from './store.js';
import { secretMatches, testHooksActive, TEST_HOOKS_SECRET_HEADER, type Env } from './env.js';
import { invalidateConfigCaches } from '../llm/config.js';

export interface HandlerDeps {
  store: TestConfigStore;
  env?: Env;
  now?: () => number;
  flush?: () => void;
}
type Code = 'VALIDATION_ERROR' | 'UNAUTHORIZED' | 'NOT_FOUND' | 'INTERNAL_ERROR';
/** 错误体：openapi Error schema（扁平 { code, message, details? }，开发规范 §7）。 */
function err(
  status: number,
  code: Code,
  message: string,
  details?: Record<string, unknown>,
): Response {
  return Response.json(details ? { code, message, details } : { code, message }, { status });
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 先看 TEST_HOOKS_ENABLED（关闭或 prod → 404，不暴露存在），再校验 TEST_HOOKS_SECRET（错 → 401）。 */
function guard(req: Request, env: Env): Response | null {
  if (env['TEST_HOOKS_ENABLED'] !== 'true' || !testHooksActive(env))
    return err(404, 'NOT_FOUND', '未找到');
  if (!secretMatches(req.headers.get(TEST_HOOKS_SECRET_HEADER), env['TEST_HOOKS_SECRET'])) {
    return err(401, 'UNAUTHORIZED', '未授权');
  }
  return null;
}
async function body(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const b: unknown = await req.json();
    return b && typeof b === 'object' && !Array.isArray(b) ? (b as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
function parseScope(v: unknown): { ok: true; scope: string | null } | { ok: false } {
  if (v === undefined || v === null) return { ok: true, scope: null };
  return typeof v === 'string' && UUID.test(v)
    ? { ok: true, scope: v.toLowerCase() }
    : { ok: false };
}
function parseFlush(v: unknown): boolean | undefined {
  return v === undefined ? false : typeof v === 'boolean' ? v : undefined;
}

/** PUT { key, value, scope_user_id?, ttl_seconds?, flush_cache? } */
export async function handlePut(req: Request, d: HandlerDeps): Promise<Response> {
  const env = d.env ?? process.env;
  const g = guard(req, env);
  if (g) return g;
  const b = await body(req);
  if (!b) return err(400, 'VALIDATION_ERROR', '请求体需为 JSON 对象');
  const key = b['key'];
  if (!isTestConfigKey(key))
    return err(400, 'VALIDATION_ERROR', '不允许修改该配置键', { allowed: TEST_CONFIG_KEY_LIST });
  const value = normalizeValue(key, b['value']);
  if (value === undefined) return err(400, 'VALIDATION_ERROR', '配置值类型不合法', { key });
  const sc = parseScope(b['scope_user_id']);
  if (!sc.ok) return err(400, 'VALIDATION_ERROR', 'scope_user_id 需为 uuid');
  const flush = parseFlush(b['flush_cache']);
  if (flush === undefined) return err(400, 'VALIDATION_ERROR', 'flush_cache 需为 boolean');
  let ttlMs = USER_SCOPE_TTL_MS;
  if (b['ttl_seconds'] !== undefined) {
    const t = b['ttl_seconds'];
    if (sc.scope === null || typeof t !== 'number' || !Number.isInteger(t) || t < 1 || t > 86_400)
      return err(400, 'VALIDATION_ERROR', 'ttl_seconds 仅用户级可用，1–86400');
    ttlMs = t * 1000;
  }
  const now = (d.now ?? Date.now)();
  const expires_at = sc.scope === null ? null : now + ttlMs;
  await d.store.upsert({ key, value, scope_user_id: sc.scope, expires_at });
  if (flush) (d.flush ?? invalidateConfigCaches)();
  return Response.json({
    key,
    value,
    scope_user_id: sc.scope,
    expires_at: expires_at === null ? null : new Date(expires_at).toISOString(),
    cache_flushed: flush,
  });
}

/** DELETE { scope_user_id?, key?, flush_cache? }：带 scope 清该用户；不带清全局测试覆盖。 */
export async function handleDelete(req: Request, d: HandlerDeps): Promise<Response> {
  const env = d.env ?? process.env;
  const g = guard(req, env);
  if (g) return g;
  const text = await req.text();
  let b: Record<string, unknown> = {};
  if (text.trim()) {
    try {
      const p: unknown = JSON.parse(text);
      if (!p || typeof p !== 'object' || Array.isArray(p)) throw 0;
      b = p as Record<string, unknown>;
    } catch {
      return err(400, 'VALIDATION_ERROR', '请求体需为 JSON 对象');
    }
  }
  const url = new URL(req.url);
  const sc = parseScope(b['scope_user_id'] ?? url.searchParams.get('scope_user_id') ?? undefined);
  if (!sc.ok) return err(400, 'VALIDATION_ERROR', 'scope_user_id 需为 uuid');
  const k = b['key'];
  if (k !== undefined && !isTestConfigKey(k))
    return err(400, 'VALIDATION_ERROR', '不允许修改该配置键', { allowed: TEST_CONFIG_KEY_LIST });
  const flush = parseFlush(b['flush_cache']);
  if (flush === undefined) return err(400, 'VALIDATION_ERROR', 'flush_cache 需为 boolean');
  const removed = await d.store.remove(sc.scope, k as Parameters<TestConfigStore['remove']>[1]);
  if (flush) (d.flush ?? invalidateConfigCaches)();
  return Response.json({ scope_user_id: sc.scope, removed, cache_flushed: flush });
}
