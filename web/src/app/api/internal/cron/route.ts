// POST /api/internal/cron?job=delete_originals|cleanup_parse_failed|reembed
// daily.yml 带 Authorization: Bearer $CRON_SECRET。内部接口，不进 openapi。
// 未配置 CRON_SECRET → 503；缺失或不匹配 → 401。都不跑任务，也不记录请求头（开发规范 §8）。
// 不看 TEST_HOOKS_ENABLED / TEST_HOOKS_SECRET。
import '@/server/kb/deps';
import { CRON_JOBS } from '@/server/cron/jobs';
import { secretMatches } from '@/server/testConfig/env';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function bearer(req: Request): string | null {
  const header = req.headers.get('authorization');
  if (!header) return null;
  const matched = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return matched?.[1] ?? null;
}

function json(status: number, body: Record<string, unknown>): Response {
  return Response.json(body, { status });
}

export async function POST(req: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET;
  if (!secret) return json(503, { code: 'UNAVAILABLE', message: 'cron unavailable' });
  // secretMatches 先做 sha256 再 timingSafeEqual。这里不把 Authorization 写入日志。
  if (!secretMatches(bearer(req), secret)) {
    return json(401, { code: 'UNAUTHORIZED', message: 'unauthorized' });
  }
  const job = new URL(req.url).searchParams.get('job') ?? '';
  const run = Object.hasOwn(CRON_JOBS, job) ? CRON_JOBS[job] : undefined;
  if (!run) return json(400, { code: 'VALIDATION_ERROR', message: 'unknown job' });
  try {
    const { swept } = await run();
    return json(200, { job, swept });
  } catch {
    console.error(JSON.stringify({ event: 'cron_failed', job: job.slice(0, 64) }));
    return json(500, { code: 'INTERNAL_ERROR', message: 'cron failed' });
  }
}
