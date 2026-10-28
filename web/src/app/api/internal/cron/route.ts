// POST /api/internal/cron?job=delete_originals|cleanup_parse_failed|reembed|purge_soft_deleted
// delete_originals 同一次调用还跑 PPT 30 天与导出 24h 清扫，某一项失败不挡住另外两项。
// purge_soft_deleted 按 entry、category、space 硬删软删超过 30 天的行，某一类失败不挡住另外两类。
// daily.yml 带 Authorization: Bearer $CRON_SECRET。内部接口，不进 openapi。调度时刻不在这里改。
// 未配置 CRON_SECRET → 503；缺失或不匹配 → 401。都不跑任务，也不记录请求头（开发规范 §8）。
// 不看 TEST_HOOKS_ENABLED / TEST_HOOKS_SECRET。
import '@/server/kb/deps';
import { purgeBridgeJobs } from '@/server/bridge/repo';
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
    await purgeBridgeJobs(); // 0019 正文满 24h 清空。生产与无密钥时直接返回。
    const { swept, jobs } = await run();
    if (jobs?.some((item) => !item.ok)) {
      return json(500, { code: 'INTERNAL_ERROR', message: 'cron failed', jobs });
    }
    return json(200, jobs ? { job, swept, jobs } : { job, swept });
  } catch {
    console.error(JSON.stringify({ event: 'cron_failed', job: job.slice(0, 64) }));
    return json(500, { code: 'INTERNAL_ERROR', message: 'cron failed' });
  }
}
