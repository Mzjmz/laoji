import type { Repo } from '../repo/types';

/**
 * GET /config/public（裁定 §1）：匿名可读、不返回 401；返回 public_config 全部行，
 * 另由服务端以 service_role 读 system_config.feature_questions_enabled 只读透出，其他 system_config 项不透出。
 * 60 秒缓存在 Supabase 实现层（SupabaseCoreRepo.loadConfig：TTL + 并发合并 + 失败不缓存）。
 */
export async function getPublicConfig(repo: Repo): Promise<Record<string, unknown>> {
  const [cfg, questions] = await Promise.all([
    repo.getPublicConfig(),
    repo.getFeatureQuestionsEnabled(),
  ]);
  return {
    ...cfg,
    wechat_login_enabled: cfg.wechat_login_enabled === true,
    terms_version: typeof cfg.terms_version === 'string' ? cfg.terms_version : '',
    feature_questions_enabled: questions,
  };
}
