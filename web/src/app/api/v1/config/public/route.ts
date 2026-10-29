import '@/server/kb/deps';
import { getDeps } from '@/server/kb/context';
import { handle, json } from '@/server/http/respond';
import { PUBLIC_CONFIG_WHITELIST, getPublicConfig } from '@/server/kb/services/config';

export const runtime = 'nodejs';

/** 再滤一次，与服务层同一份 openapi 具名字段。预算、熔断、截断和限额不进入匿名响应。 */
export const GET = handle(async () => {
  const cfg = await getPublicConfig(getDeps().repo);
  const body: Record<string, unknown> = {};
  for (const key of PUBLIC_CONFIG_WHITELIST) {
    if (Object.prototype.hasOwnProperty.call(cfg, key)) body[key] = cfg[key];
  }
  return json(body, 200);
});
