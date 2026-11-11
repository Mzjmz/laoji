// 领取 / 完成只认 Bearer LLM_BRIDGE_TOKEN。生产在读令牌之前返回 404。不看 cookie 或 session。
import { timingSafeEqual } from 'node:crypto';
import {
  findBridgePii,
  SupabaseBridgeRepo,
  type BridgeJob,
  type BridgeRepo,
} from '@/server/bridge/repo';
import { getServiceClient } from '@/server/db/supabase';
import { isNonProdAppEnv, type Env } from '@/server/testConfig/env';

export const BRIDGE_WORKER_HEADER = 'x-bridge-worker';

export type BridgeHttpDeps = {
  env?: Env;
  repo?: BridgeRepo;
};

function json(status: number, body: Record<string, unknown>): Response {
  return Response.json(body, { status });
}

function notFound(): Response {
  return json(404, { code: 'NOT_FOUND', message: '未找到' });
}

function bearer(req: Request): string | null {
  const header = req.headers.get('authorization');
  if (!header) return null;
  const matched = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return matched?.[1] ?? null;
}

/** 只在等长缓冲上调用 timingSafeEqual。长度不同先对期望值做一次等长比较，再拒绝。 */
function tokensEqual(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  if (a.length !== b.length) {
    timingSafeEqual(b, Buffer.alloc(b.length));
    return false;
  }
  return timingSafeEqual(a, b);
}

/** 生产分支不会走到这里。缺失、空白或不相等一律 401，响应不带回令牌。 */
function unauthorized(req: Request, env: Env): Response | null {
  const expected = env['LLM_BRIDGE_TOKEN'];
  const given = bearer(req);
  if (typeof expected !== 'string' || expected.length === 0 || given === null) {
    return json(401, { code: 'UNAUTHORIZED', message: '未授权' });
  }
  if (!tokensEqual(given, expected)) return json(401, { code: 'UNAUTHORIZED', message: '未授权' });
  return null;
}

function workerOf(req: Request): string | null {
  const raw = req.headers.get(BRIDGE_WORKER_HEADER);
  if (raw === null) return null;
  const worker = raw.trim();
  if (worker.length < 1 || worker.length > 128) return null;
  return worker;
}

function repoOf(deps: BridgeHttpDeps, env: Env): BridgeRepo {
  return deps.repo ?? new SupabaseBridgeRepo(getServiceClient(env));
}

/** Next 传入的 context 没有 env / repo。测试才注入。 */
export function bridgeDeps(value: unknown): BridgeHttpDeps {
  if (!value || typeof value !== 'object') return {};
  const rec = value as Record<string, unknown>;
  if (!('repo' in rec) && !('env' in rec)) return {};
  return {
    env: rec['env'] as Env | undefined,
    repo: rec['repo'] as BridgeRepo | undefined,
  };
}

function open(req: Request, deps: BridgeHttpDeps): Env | Response {
  const env = deps.env ?? process.env;
  if (!isNonProdAppEnv(env)) return notFound();
  const denied = unauthorized(req, env);
  return denied ?? env;
}

function claimBody(job: BridgeJob): Record<string, unknown> {
  return {
    id: job.id,
    kind: job.kind,
    attempts: job.attempts,
    expires_at: job.expires_at,
    payload_redacted: job.payload_redacted,
  };
}

type CompleteBody = { ok: boolean; result: unknown; error: string | null };

function parseComplete(value: unknown): CompleteBody | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const body = value as Record<string, unknown>;
  if (body['ok'] === true) {
    if (!Object.hasOwn(body, 'result')) return null;
    return { ok: true, result: body['result'], error: null };
  }
  if (body['ok'] !== false) return null;
  const error = body['error'];
  if (error !== undefined && typeof error !== 'string') return null;
  return {
    ok: false,
    result: Object.hasOwn(body, 'result') ? body['result'] : undefined,
    error: typeof error === 'string' ? error : null,
  };
}

export async function handleBridgeClaim(
  req: Request,
  deps: BridgeHttpDeps = {},
): Promise<Response> {
  const env = open(req, deps);
  if (env instanceof Response) return env;
  const worker = workerOf(req);
  if (!worker) return json(400, { code: 'VALIDATION_ERROR', message: '缺少 worker' });
  const job = await repoOf(deps, env).claim(worker);
  if (!job) return new Response(null, { status: 204 });
  return json(200, claimBody(job));
}

export async function handleBridgeComplete(
  req: Request,
  id: string,
  deps: BridgeHttpDeps = {},
): Promise<Response> {
  const env = open(req, deps);
  if (env instanceof Response) return env;
  const worker = workerOf(req);
  if (!worker) return json(400, { code: 'VALIDATION_ERROR', message: '缺少 worker' });
  let parsed: unknown;
  try {
    parsed = await req.json();
  } catch {
    return json(400, { code: 'VALIDATION_ERROR', message: '请求体需为 JSON 对象' });
  }
  const body = parseComplete(parsed);
  if (!body) return json(400, { code: 'VALIDATION_ERROR', message: '请求体需为 JSON 对象' });
  if (body.result !== undefined && findBridgePii(body.result)) {
    return json(400, { code: 'VALIDATION_ERROR', message: 'bridge_payload_rejected' });
  }
  const repo = repoOf(deps, env);
  const done = await repo.complete({
    id,
    worker,
    ok: body.ok,
    result: body.ok ? body.result : null,
    error: body.ok ? null : body.error,
  });
  if (done) return json(200, { id: done.id, status: done.status });
  const current = await repo.get(id);
  if (!current) return json(404, { code: 'NOT_FOUND', message: '未找到' });
  if (current.status === 'failed' && current.error === 'timeout') {
    return json(409, { code: 'STATE_CONFLICT', message: '任务已超时' });
  }
  if (current.status === 'cancelled') {
    return json(409, { code: 'STATE_CONFLICT', message: '任务已取消' });
  }
  if (
    current.claimed_by === worker &&
    (current.status === 'succeeded' || current.status === 'failed')
  ) {
    return json(200, { id: current.id, status: current.status });
  }
  return json(409, { code: 'STATE_CONFLICT', message: '不是当前持有者' });
}
