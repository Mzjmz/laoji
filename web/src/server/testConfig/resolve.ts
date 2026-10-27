import { TEST_CONFIG_KEYS, type TestConfigKey } from './keys.js';
import { getTestConfigStore, type TestConfigStore } from './store.js';
import { testHooksActive, type Env } from './env.js';
import type { ConfigSource } from '../llm/config.js';

export interface ResolveDeps {
  store: TestConfigStore;
  /** 正式配置（system_config / public_config / quota_config 的当前值），缺省回落代码默认值 */
  base?: (key: TestConfigKey, userId: string | null) => Promise<unknown>;
  env?: Env;
  now?: () => number;
}
/**
 * 配额/开关/网关读配置的统一入口。顺序：用户级测试覆盖 → 全局测试覆盖 → 正式配置 → 代码默认。
 * TEST_HOOKS 未开启（或 prod）时完全不查 store，残留覆盖不生效。
 */
export async function resolveConfig(
  key: TestConfigKey,
  userId: string | null,
  d: ResolveDeps,
): Promise<boolean | number | null> {
  const env = d.env ?? process.env;
  // 读路径第一步只看 TEST_HOOKS_ENABLED。不是精确的 true（或 prod）就不查覆盖表。
  if (env['TEST_HOOKS_ENABLED'] === 'true' && testHooksActive(env)) {
    const now = (d.now ?? Date.now)();
    if (userId) {
      const u = await d.store.get(key, userId, now);
      if (u) return u.value;
    }
    const g = await d.store.get(key, null, now);
    if (g) return g.value;
  }
  const spec = TEST_CONFIG_KEYS[key];
  const b = d.base ? await d.base(key, userId) : undefined;
  if (typeof b === 'boolean' || typeof b === 'number') return b;
  if (b === null && (spec.kind === 'int_or_null' || spec.kind === 'epoch_ms_or_null')) return null;
  if (typeof b === 'string' && b !== '') {
    if (b === 'true') return true;
    if (b === 'false') return false;
    if (b === 'null' && (spec.kind === 'int_or_null' || spec.kind === 'epoch_ms_or_null'))
      return null;
    if (!Number.isNaN(+b)) return +b;
  }
  return spec.default;
}

/**
 * qa_daily 上限：用户级测试覆盖 → 全局测试覆盖 → quota_config（调用方传入）→ 代码默认 50。
 * 其它 *_daily 不走这里。钩子关闭时等于 quotaConfigValue / 默认。
 */
export async function resolveQaDailyLimit(
  userId: string,
  quotaConfigValue: number | undefined,
  d: { store?: TestConfigStore; env?: Env; now?: () => number } = {},
): Promise<number> {
  const v = await resolveConfig('qa_daily', userId, {
    store: d.store ?? getTestConfigStore(),
    env: d.env,
    now: d.now,
    base: async () => quotaConfigValue,
  });
  return typeof v === 'number' ? v : (quotaConfigValue ?? TEST_CONFIG_KEYS.qa_daily.default);
}

/** 给 LLM 网关用：在正式 system_config 上叠加全局测试覆盖（网关配置不分用户）。钩子关闭时原样返回。 */
export class TestOverlayConfigSource implements ConfigSource {
  constructor(
    private base: ConfigSource,
    private store: TestConfigStore,
    private env: Env = process.env,
  ) {}
  async getAll(): Promise<Record<string, unknown>> {
    const raw = await this.base.getAll();
    if (this.env['TEST_HOOKS_ENABLED'] !== 'true' || !testHooksActive(this.env)) return raw;
    const out = { ...raw };
    for (const o of await this.store.listGlobal()) out[o.key] = o.value;
    return out;
  }
}
