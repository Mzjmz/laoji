import 'server-only';
import { isTestConfigKey, type TestConfigKey } from './keys.js';
import type { TestConfigOverride, TestConfigStore } from './store.js';

const TABLE = 'test_config_override';
const COLS = 'id,key,value,scope_user_id,expires_at';

type Row = Record<string, unknown>;

interface PgError {
  code?: string;
}

interface PgResult<T> {
  data: T;
  error: PgError | null;
}

/** 只覆盖 PgTestConfigStore 实际调用的 PostgREST 链。service_role 客户端在边界处断言成这个形状。 */
export interface TestConfigQuery extends PromiseLike<PgResult<Row[] | null>> {
  select(columns: string): TestConfigQuery;
  insert(row: Row): TestConfigQuery;
  update(row: Row): TestConfigQuery;
  delete(): TestConfigQuery;
  eq(column: string, value: unknown): TestConfigQuery;
  is(column: string, value: null): TestConfigQuery;
}

export interface TestConfigDb {
  from(table: string): TestConfigQuery;
}

function dbError(error: PgError): Error {
  return new Error(`db error ${error.code ?? 'unknown'}`);
}

async function rowsOf(q: TestConfigQuery): Promise<Row[]> {
  const { data, error } = await q;
  if (error) throw dbError(error);
  return data ?? [];
}

function byScope(q: TestConfigQuery, scope: string | null): TestConfigQuery {
  return scope === null ? q.is('scope_user_id', null) : q.eq('scope_user_id', scope);
}

function expiresMs(raw: unknown): number | null | undefined {
  if (raw == null) return null;
  if (typeof raw !== 'string') return undefined;
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? undefined : ms;
}

function toOverride(row: Row): TestConfigOverride | undefined {
  if (!isTestConfigKey(row['key'])) return undefined;
  const value = row['value'];
  if (value !== null && typeof value !== 'boolean' && typeof value !== 'number') return undefined;
  const scope = row['scope_user_id'];
  if (scope !== null && typeof scope !== 'string') return undefined;
  const expires = expiresMs(row['expires_at']);
  if (expires === undefined) return undefined;
  return { key: row['key'], value, scope_user_id: scope, expires_at: expires };
}

/** 与内存实现一致：expires_at === now 视为已过期。 */
function live(row: TestConfigOverride, now: number): boolean {
  return row.expires_at === null || row.expires_at > now;
}

/**
 * test_config_override（迁移 0008，仅 service_role）。
 * 唯一索引是 (key, coalesce(scope_user_id, nil uuid))，PostgREST onConflict 对不上，
 * 所以按 key + scope_user_id 先查再 update 或 insert。过期行留在表里，读时丢掉。
 */
export class PgTestConfigStore implements TestConfigStore {
  constructor(private db: TestConfigDb) {}

  async upsert(o: TestConfigOverride): Promise<void> {
    const found = await rowsOf(
      byScope(this.db.from(TABLE).select(COLS).eq('key', o.key), o.scope_user_id),
    );
    const patch = {
      value: o.value,
      expires_at: o.expires_at === null ? null : new Date(o.expires_at).toISOString(),
      updated_at: new Date().toISOString(),
    };
    const id = found[0]?.['id'];
    if (id !== undefined && id !== null) {
      await rowsOf(this.db.from(TABLE).update(patch).eq('id', id));
      return;
    }
    await rowsOf(
      this.db.from(TABLE).insert({
        key: o.key,
        scope_user_id: o.scope_user_id,
        ...patch,
      }),
    );
  }

  async remove(scope: string | null, key?: TestConfigKey): Promise<number> {
    let q = byScope(this.db.from(TABLE).delete(), scope);
    if (key) q = q.eq('key', key);
    return (await rowsOf(q.select('id'))).length;
  }

  async get(
    key: TestConfigKey,
    scope: string | null,
    now: number,
  ): Promise<TestConfigOverride | undefined> {
    const found = await rowsOf(byScope(this.db.from(TABLE).select(COLS).eq('key', key), scope));
    for (const row of found) {
      const parsed = toOverride(row);
      if (parsed && live(parsed, now)) return parsed;
    }
    return undefined;
  }

  async listGlobal(): Promise<TestConfigOverride[]> {
    const now = Date.now();
    const found = await rowsOf(this.db.from(TABLE).select(COLS).is('scope_user_id', null));
    const out: TestConfigOverride[] = [];
    for (const row of found) {
      const parsed = toOverride(row);
      if (parsed && live(parsed, now)) out.push(parsed);
    }
    return out;
  }
}
