/** FIX-Q2703：未登录的非法 JSON 先鉴权，返回 401；已登录仍是 400。两种 PPT_REPO 都覆盖。 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PATCH } from '@/app/api/v1/ppt/projects/[projectId]/route';
import { POST } from '@/app/api/v1/ppt/projects/route';
import { PptDb, setPptDb } from '@/server/ppt/projects';
import { TOKEN, installMemDeps } from '../kb/route-helpers';

const ORIGINAL = process.env.PPT_REPO;
installMemDeps();

function restoreRepo(): void {
  if (ORIGINAL === undefined) delete process.env.PPT_REPO;
  else process.env.PPT_REPO = ORIGINAL;
}

beforeEach(() => {
  setPptDb(new PptDb());
  restoreRepo();
});
afterEach(() => {
  setPptDb(null);
  restoreRepo();
});

const MODES = ['default', 'supabase'] as const;
type Mode = (typeof MODES)[number];
type Hit = { status: number; body: Record<string, unknown> | null };
type Route = (req: Request, ctx: { params: Promise<{ projectId: string }> }) => Promise<Response>;

function applyRepoMode(mode: Mode): void {
  if (mode === 'supabase') process.env.PPT_REPO = 'supabase';
  else delete process.env.PPT_REPO;
}

async function badJson(
  handler: Route,
  method: 'POST' | 'PATCH',
  token: string | null,
): Promise<Hit> {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  const req = new Request('http://x/ppt/projects', { method, headers, body: '{' });
  const res = await handler(req, {
    params: Promise.resolve({ projectId: '00000000-0000-4000-8000-000000000001' }),
  });
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : null };
}

describe('PPT 项目路由先鉴权再读请求体', () => {
  it('未登录的非法 JSON：POST 与 PATCH 在两种 PPT_REPO 下都返回 401', async () => {
    for (const mode of MODES) {
      applyRepoMode(mode);
      const post = await badJson(POST, 'POST', null);
      const patch = await badJson(PATCH, 'PATCH', null);
      expect(post, mode).toMatchObject({ status: 401, body: { code: 'UNAUTHORIZED' } });
      expect(patch, mode).toMatchObject({ status: 401, body: { code: 'UNAUTHORIZED' } });
    }
  });

  it('已登录的非法 JSON：POST 与 PATCH 在两种 PPT_REPO 下仍返回 400', async () => {
    for (const mode of MODES) {
      applyRepoMode(mode);
      const post = await badJson(POST, 'POST', TOKEN);
      const patch = await badJson(PATCH, 'PATCH', TOKEN);
      expect(post, mode).toMatchObject({
        status: 400,
        body: { code: 'VALIDATION_ERROR', details: { field: 'body', reason: 'invalid_json' } },
      });
      expect(patch, mode).toMatchObject({
        status: 400,
        body: { code: 'VALIDATION_ERROR', details: { field: 'body', reason: 'invalid_json' } },
      });
    }
  });
});
