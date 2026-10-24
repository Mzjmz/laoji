/**
 * AC-16-8（PRD v2.7）：日配额用尽、每卡重试耗尽、每用户重试耗尽分开触发。
 * 服务端 429 的 code 与 details 须让现有 resolveError 选中 S36 / J16a / J16b。
 * 文案 key 只用附录 F 已有项。不重测前端对照表。
 * 路由按 openapi generateJobCardAnalysis / retryJobCardStep。不调用真实模型。
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { ApiErrorBody } from '@/lib/errors';
import { resolveError } from '@/lib/errors';
import { UID } from './helpers';
import { call, installMemDeps } from './route-helpers';

const st = installMemDeps();
const DATE = '2026-10-28';
const CARD = '33333333-3333-4333-8333-333333333333';
const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../src');

type Post = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

type Action = 'breakdown' | 'retry';

function exhaustJobprep() {
  st.repo.usage.set(`${UID}:${DATE}`, [{ key: 'jobprep_daily', used: 10, reserved: 0 }]);
}

function viewOf(body: Record<string, unknown> | null) {
  const code = body?.code;
  const raw = body?.details;
  const details =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return resolveError(
    {
      code: (typeof code === 'string' ? code : 'INTERNAL_ERROR') as ApiErrorBody['code'],
      message: typeof body?.message === 'string' ? body.message : '',
      details,
    },
    'prep',
    { 功能: '岗位解析' },
  );
}

async function postAction(action: Action, jobCardId: string) {
  const rel = path.join('app', 'api', 'v1', 'job-cards', '[jobCardId]', action, 'route.ts');
  const file = path.join(SRC, rel);
  expect(existsSync(file), `AC-16-8: 缺少 ${rel}`).toBe(true);
  const mod = (await import(pathToFileURL(file).href)) as { POST?: Post };
  expect(typeof mod.POST, `AC-16-8: ${rel} 没有 POST`).toBe('function');
  return call(mod.POST as Post, 'POST', {
    params: { jobCardId },
    path: `/job-cards/${jobCardId}/${action}`,
    body: {},
  });
}

describe('AC-16-8 三种 429', () => {
  it.fails(
    'AC-16-8: 日配额用尽应返回 429 QUOTA_EXCEEDED，details 让前端选 S36（quota.exhausted）。BASE 没有 POST /job-cards/{jobCardId}/breakdown',
    async () => {
      exhaustJobprep();
      const before = st.llm.calls;
      const res = await postAction('breakdown', CARD);
      expect(res.status).toBe(429);
      expect(res.body?.code).toBe('QUOTA_EXCEEDED');
      const view = viewOf(res.body);
      expect(view.key).toBe('quota.exhausted');
      expect(view.cell).toBe('S36、prep S36、J25（确认后已满）');
      expect(st.llm.calls).toBe(before);
    },
  );

  it.fails(
    'AC-16-8: 每卡重试耗尽应返回 429 RETRY_LIMIT，details.scope=card，前端选 J16a（prep.retry_limit_card）。BASE 没有 POST /job-cards/{jobCardId}/retry',
    async () => {
      const before = st.llm.calls;
      const res = await postAction('retry', CARD);
      expect(res.status).toBe(429);
      expect(res.body?.code).toBe('RETRY_LIMIT');
      const details = (res.body?.details ?? {}) as Record<string, unknown>;
      expect(details.scope).toBe('card');
      const view = viewOf(res.body);
      expect(view.key).toBe('prep.retry_limit_card');
      expect(view.cell).toBe('J16a');
      expect(st.llm.calls).toBe(before);
    },
  );

  it.fails(
    'AC-16-8: 每用户重试耗尽应返回 429 RETRY_LIMIT，details.scope=user，前端选 J16b（prep.retry_limit_user）。BASE 没有 POST /job-cards/{jobCardId}/retry',
    async () => {
      const before = st.llm.calls;
      const res = await postAction('retry', CARD);
      expect(res.status).toBe(429);
      expect(res.body?.code).toBe('RETRY_LIMIT');
      const details = (res.body?.details ?? {}) as Record<string, unknown>;
      expect(details.scope).toBe('user');
      const view = viewOf(res.body);
      expect(view.key).toBe('prep.retry_limit_user');
      expect(view.cell).toBe('J16b');
      expect(st.llm.calls).toBe(before);
    },
  );
});
