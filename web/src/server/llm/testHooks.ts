import type { MockFault } from './providers.js';
import type { Scene } from './types.js';
import { testHooksActive } from '../testConfig/env.js';
/**
 * MOCK_LLM_FAULT=timeout|5xx|malformed（只认这三个名字；旧别名 error/bad_json 已按架构师决定删除），
 * 可按 scene 限定：`job_match:timeout`、`embedding:5xx`，多个用逗号分隔。chat 与 embed 都走这里。只在 testHooksActive（TEST_HOOKS_ENABLED=true 且 isNonProdAppEnv 白名单）时生效。
 */
export function faultFromEnv(
  scene: Scene,
  env: Record<string, string | undefined> = process.env,
): MockFault {
  if (!testHooksActive(env)) return null;
  const raw = env['MOCK_LLM_FAULT'];
  if (!raw) return null;
  const norm = (v: string): MockFault =>
    v === 'timeout' ? 'timeout' : v === '5xx' ? '5xx' : v === 'malformed' ? 'malformed' : null;
  for (const part of raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)) {
    const [a, b] = part.split(':');
    if (b === undefined) {
      const f = norm(a!);
      if (f) return f;
    } else if (a === scene) {
      const f = norm(b);
      if (f) return f;
    }
  }
  return null;
}
