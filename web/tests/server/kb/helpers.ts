import type { Ctx } from '@/server/kb/context';
import { MockEmbedder, type Embedder } from '@/server/kb/embed';
import { MemoryRepo } from '@/server/kb/repo/memory';

export const UID = '11111111-1111-4111-8111-111111111111';
export const OTHER = '22222222-2222-4222-8222-222222222222';
export const clock = { now: () => new Date('2026-10-28T02:00:00Z') };

/** 内存 Repo + 已登录用户的 Ctx（服务层测试共用）。默认注入确定性 MockEmbedder。 */
export function memCtx(
  repo = new MemoryRepo(),
  userId = UID,
  embedder: Embedder = new MockEmbedder(),
): Ctx & { repo: MemoryRepo } {
  if (!repo.profiles.has(userId)) {
    repo.profiles.set(userId, {
      id: userId,
      email: 'a@example.com',
      nickname: null,
      avatar_url: null,
      avatar_file_id: null,
      target_roles: [],
      onboarded: false,
      status: 'active',
      created_at: '2026-10-28T00:00:00Z',
    });
  }
  return { repo, clock, userId, embedder };
}

/** 断言 Promise 以 HttpError 失败，返回 { code, status, details } 便于比对。 */
export async function err(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    const x = e as { code?: string; status?: number; details?: Record<string, unknown> };
    return { code: x.code, status: x.status, details: x.details };
  }
  throw new Error('expected rejection');
}
