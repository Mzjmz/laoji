import type { TestConfigKey } from './keys.js';
import type { SqlExecutor } from '../llm/log.js';
import { getServiceClient } from '../db/supabase.js';
import type { Env } from './env.js';
import { PgTestConfigStore as ServiceRoleTestConfigStore, type TestConfigDb } from './pg-store.js';

export const USER_SCOPE_TTL_MS = 24 * 3600_000;
export interface TestConfigOverride {
  key: TestConfigKey;
  value: boolean | number | null;
  scope_user_id: string | null;
  expires_at: number | null;
}
/** 测试配置覆盖存储（service_role）。scope_user_id=null 为全局测试覆盖（不过期，DELETE 清除）。 */
export interface TestConfigStore {
  upsert(o: TestConfigOverride): Promise<void>;
  /** 删除某作用域的覆盖；key 不传则清该作用域全部。返回删除条数。 */
  remove(scope_user_id: string | null, key?: TestConfigKey): Promise<number>;
  /** 取某键的有效覆盖（已过滤过期）。 */
  get(
    key: TestConfigKey,
    scope_user_id: string | null,
    now: number,
  ): Promise<TestConfigOverride | undefined>;
  /** 全局覆盖全部（给网关配置叠加用）。 */
  listGlobal(): Promise<TestConfigOverride[]>;
}

export class InMemoryTestConfigStore implements TestConfigStore {
  rows = new Map<string, TestConfigOverride>();
  private k(scope: string | null, key: string) {
    return `${scope ?? '*'}|${key}`;
  }
  async upsert(o: TestConfigOverride) {
    this.rows.set(this.k(o.scope_user_id, o.key), { ...o });
  }
  async remove(scope: string | null, key?: TestConfigKey) {
    let n = 0;
    for (const [id, r] of this.rows)
      if (r.scope_user_id === scope && (!key || r.key === key)) {
        this.rows.delete(id);
        n++;
      }
    return n;
  }
  async get(key: TestConfigKey, scope: string | null, now: number) {
    const r = this.rows.get(this.k(scope, key));
    if (!r) return undefined;
    if (r.expires_at !== null && r.expires_at <= now) {
      this.rows.delete(this.k(scope, key));
      return undefined;
    }
    return r;
  }
  async listGlobal() {
    return [...this.rows.values()].filter((r) => r.scope_user_id === null);
  }
}

/** 进程内默认 store：测试钩子路由与额度读路径共用。测试可 setTestConfigStore 注入。 */
let activeStore: TestConfigStore | undefined;

function serviceRoleConfigured(env: Env): boolean {
  return (
    env['TEST_HOOKS_ENABLED'] === 'true' &&
    Boolean(env['SUPABASE_URL']) &&
    Boolean(env['SUPABASE_SERVICE_ROLE_KEY'])
  );
}

/**
 * TEST_HOOKS_ENABLED 正好是 true，且配了 SUPABASE_URL 与 SUPABASE_SERVICE_ROLE_KEY 时，
 * 用 test_config_override。否则内存。第一次选定后留在本进程，setTestConfigStore(undefined) 后再按当时环境选。
 */
export function getTestConfigStore(env: Env = process.env): TestConfigStore {
  if (activeStore) return activeStore;
  activeStore = serviceRoleConfigured(env)
    ? new ServiceRoleTestConfigStore(getServiceClient(env) as unknown as TestConfigDb)
    : new InMemoryTestConfigStore();
  return activeStore;
}

export function setTestConfigStore(store: TestConfigStore | undefined): void {
  activeStore = store;
}

/** 原始 SQL 形状（单测锁定）。运行时 service_role 走 pg-store.ts，不走这里。 */
export class PgTestConfigStore implements TestConfigStore {
  constructor(private db: SqlExecutor) {}
  async upsert(o: TestConfigOverride) {
    await this.db.query(
      `insert into test_config_override (key, value, scope_user_id, expires_at) values ($1, $2::jsonb, $3, $4)
       on conflict (key, coalesce(scope_user_id, '00000000-0000-0000-0000-000000000000'::uuid))
       do update set value = excluded.value, expires_at = excluded.expires_at, updated_at = now()`,
      [
        o.key,
        JSON.stringify(o.value),
        o.scope_user_id,
        o.expires_at === null ? null : new Date(o.expires_at).toISOString(),
      ],
    );
  }
  async remove(scope: string | null, key?: TestConfigKey) {
    const { rows } = await this.db.query(
      `with d as (delete from test_config_override where scope_user_id is not distinct from $1 and ($2::text is null or key = $2) returning 1)
       select count(*)::int as n from d`,
      [scope, key ?? null],
    );
    return Number(rows[0]?.['n'] ?? 0);
  }
  async get(key: TestConfigKey, scope: string | null, now: number) {
    const { rows } = await this.db.query(
      `select key, value, scope_user_id, expires_at from test_config_override
       where key = $1 and scope_user_id is not distinct from $2 and (expires_at is null or expires_at > $3)`,
      [key, scope, new Date(now).toISOString()],
    );
    const r = rows[0];
    return r ? toOverride(r) : undefined;
  }
  async listGlobal() {
    const { rows } = await this.db.query(
      `select key, value, scope_user_id, expires_at from test_config_override where scope_user_id is null`,
      [],
    );
    return rows.map(toOverride);
  }
}
function toOverride(r: Record<string, unknown>): TestConfigOverride {
  return {
    key: r['key'] as TestConfigKey,
    value: r['value'] as boolean | number | null,
    scope_user_id: (r['scope_user_id'] as string | null) ?? null,
    expires_at: r['expires_at'] ? new Date(r['expires_at'] as string).getTime() : null,
  };
}
