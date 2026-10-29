import type { Repo } from '../repo/types';

/**
 * openapi GET /config/public 具名字段。
 * 与 web/tests/server/kb/routes-config-public.test.ts 同源。
 * 预算、熔断、截断和 *_daily 不在此列。
 */
export const PUBLIC_CONFIG_WHITELIST = [
  'wechat_login_enabled',
  'terms_version',
  'resume_upload_enabled',
  'job_cards_max',
  'resume_files_max',
  'feature_questions_enabled',
] as const;

/**
 * GET /config/public（裁定 §1）：匿名可读、不返回 401。
 * 只挑上面的白名单。wechat_login_enabled / terms_version 的类型缺省保持原口径。
 * feature_questions_enabled 由服务端以 service_role 读 system_config 只读透出，其他 system_config 项不透出。
 * 60 秒缓存在 Supabase 实现层（SupabaseCoreRepo.loadConfig：TTL + 并发合并 + 失败不缓存）。
 */
export async function getPublicConfig(repo: Repo): Promise<Record<string, unknown>> {
  const [cfg, questions] = await Promise.all([
    repo.getPublicConfig(),
    repo.getFeatureQuestionsEnabled(),
  ]);
  const body: Record<string, unknown> = {};
  for (const key of PUBLIC_CONFIG_WHITELIST) {
    if (Object.prototype.hasOwnProperty.call(cfg, key)) body[key] = cfg[key];
  }
  body.wechat_login_enabled = cfg.wechat_login_enabled === true;
  body.terms_version = typeof cfg.terms_version === 'string' ? cfg.terms_version : '';
  body.feature_questions_enabled = questions;
  return body;
}
