import { TEST_CONFIG_KEYS, type TestConfigKey } from './keys.js';
import type { TestConfigStore } from './store.js';
import { testHooksActive, type Env } from './env.js';
import type { ConfigSource } from '../llm/config.js';

export interface ResolveDeps {
  store: TestConfigStore;
  /** 正式配置（system_config / public_config / quota_config 的当前值），缺省回落代码默认值 */
  base?: (key: TestConfigKey, userId: string | null) => Promise<unknown>;
  env?: Env; now?: () => number;
}
/**
 * 配额/开关/网关读配置的统一入口。顺序：用户级测试覆盖 → 全局测试覆盖 → 正式配置 → 代码默认。
 * TEST_HOOKS 未开启（或 prod）时完全不查 store，残留覆盖不生效。
 */
export async function resolveConfig(key: TestConfigKey, userId: string | null, d: ResolveDeps): Promise<boolean | number> {
  if (testHooksActive(d.env ?? process.env)) {
    const now = (d.now ?? Date.now)();
    if (userId) { const u = await d.store.get(key, userId, now); if (u) return u.value; }
    const g = await d.store.get(key, null, now); if (g) return g.value;
  }
  const b = d.base ? await d.base(key, userId) : undefined;
  if (typeof b === 'boolean' || typeof b === 'number') return b;
  if (typeof b === 'string' && b !== '') { if (b === 'true') return true; if (b === 'false') return false; if (!isNaN(+b)) return +b; }
  return TEST_CONFIG_KEYS[key].default;
}

/** 给 LLM 网关用：在正式 system_config 上叠加全局测试覆盖（网关配置不分用户）。钩子关闭时原样返回。 */
export class TestOverlayConfigSource implements ConfigSource {
  constructor(private base: ConfigSource, private store: TestConfigStore, private env: Env = process.env) {}
  async getAll(): Promise<Record<string, unknown>> {
    const raw = await this.base.getAll();
    if (!testHooksActive(this.env)) return raw;
    const out = { ...raw };
    for (const o of await this.store.listGlobal()) out[o.key] = o.value;
    return out;
  }
}
