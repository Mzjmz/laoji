/**
 * 测试钩子 12（技术方案 v2.2.2 §3 钩子 12 / §6.1）允许改的配置键名单。
 * 来源：技术方案钩子 12 原列 10 键 + 架构师裁定「其余 *_daily」（取自迁移 0003 quota_config、0004 system_config 种子）。
 * 非名单键一律 400 VALIDATION_ERROR。
 */
export type TestConfigValueKind = 'bool' | 'int' | 'number' | 'int_or_null' | 'epoch_ms_or_null';
export interface TestConfigKeySpec {
  kind: TestConfigValueKind;
  source: 'system_config' | 'public_config' | 'quota_config' | 'test_hook';
  default: boolean | number | null;
}

/** test_now_ms 上限：2100-01-01T00:00:00.000Z。0 是合法的 1970 起点，清空覆盖用 null。 */
export const MAX_TEST_NOW_MS = Date.UTC(2100, 0, 1);

export const TEST_CONFIG_KEYS = {
  // 技术方案 v2.2 原 4 键
  circuit_enabled: { kind: 'bool', source: 'system_config', default: false },
  daily_budget_usd: { kind: 'number', source: 'system_config', default: 15 },
  resume_upload_enabled: { kind: 'bool', source: 'public_config', default: true },
  job_step_retry_daily: { kind: 'int', source: 'system_config', default: 3 },
  // 配额上限（quota_config，0003 种子）
  qa_daily: { kind: 'int', source: 'quota_config', default: 50 },
  organize_daily: { kind: 'int', source: 'quota_config', default: 30 },
  jobprep_daily: { kind: 'int', source: 'quota_config', default: 10 },
  questions_daily: { kind: 'int', source: 'quota_config', default: 5 },
  ppt_daily: { kind: 'int', source: 'quota_config', default: 3 },
  export_daily: { kind: 'int', source: 'quota_config', default: 5 },
  otp_email_daily: { kind: 'int', source: 'quota_config', default: 10 },
  // 其余 *_daily（system_config，0004 种子）
  job_step_retry_user_daily: { kind: 'int', source: 'system_config', default: 10 },
  // 岗位卡总数上限（PRD v2.7 附录：job_cards_max=50；0008 补种 system_config）
  job_cards_max: { kind: 'int', source: 'system_config', default: 50 },
  // 功能开关
  feature_questions_enabled: { kind: 'bool', source: 'system_config', default: false },
  feature_p1_1b_enabled: { kind: 'bool', source: 'system_config', default: false },
  feature_p1_1d_enabled: { kind: 'bool', source: 'system_config', default: false },
  // 每用户条目上限。null = 不设硬顶（0008 种子 entries_max=null，第 10001 条可写）
  entries_max: { kind: 'int_or_null', source: 'system_config', default: null },
  // 钩子 1：绝对时间（epoch ms）。null = 不覆盖时钟。只活在测试覆盖里，不是 system_config 种子。
  test_now_ms: { kind: 'epoch_ms_or_null', source: 'test_hook', default: null },
} as const satisfies Record<string, TestConfigKeySpec>;

export type TestConfigKey = keyof typeof TEST_CONFIG_KEYS;
export const TEST_CONFIG_KEY_LIST = Object.keys(TEST_CONFIG_KEYS) as TestConfigKey[];
export function isTestConfigKey(k: unknown): k is TestConfigKey {
  return typeof k === 'string' && Object.prototype.hasOwnProperty.call(TEST_CONFIG_KEYS, k);
}
/** 校验并规范化值；不合法返回 undefined。entries_max / test_now_ms 允许 null。 */
export function normalizeValue(
  key: TestConfigKey,
  v: unknown,
): boolean | number | null | undefined {
  const spec: TestConfigKeySpec = TEST_CONFIG_KEYS[key];
  if ((spec.kind === 'int_or_null' || spec.kind === 'epoch_ms_or_null') && v === null) return null;
  if (spec.kind === 'epoch_ms_or_null') {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > MAX_TEST_NOW_MS)
      return undefined;
    return v;
  }
  if (spec.kind === 'bool') return typeof v === 'boolean' ? v : undefined;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return undefined;
  if (spec.kind === 'int' || spec.kind === 'int_or_null')
    return Number.isInteger(v) && v <= 100_000 ? v : undefined;
  return v <= 1_000_000 ? v : undefined;
}
