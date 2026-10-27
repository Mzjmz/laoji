import '@/server/kb/deps';
import { getDeps } from '@/server/kb/context';
import { handle, json } from '@/server/http/respond';
import { getPublicConfig } from '@/server/kb/services/config';

export const runtime = 'nodejs';

/** openapi getPublicConfig 具名字段。预算、熔断、截断和限额不进入匿名响应。 */
const PUBLIC_CONFIG_KEYS = new Set<string>([
  'wechat_login_enabled',
  'terms_version',
  'resume_upload_enabled',
  'job_cards_max',
  'resume_files_max',
  'feature_questions_enabled',
]);

export const GET = handle(async () => {
  const cfg = await getPublicConfig(getDeps().repo);
  const body: Record<string, unknown> = {};
  for (const key of PUBLIC_CONFIG_KEYS) {
    if (Object.prototype.hasOwnProperty.call(cfg, key)) body[key] = cfg[key];
  }
  return json(body, 200);
});
