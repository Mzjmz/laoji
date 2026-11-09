import 'server-only';
import type { Ctx } from '@/server/kb/context';
import { trackServerEvent } from '@/server/kb/services/events';
import { holdQuota } from '@/server/kb/services/quota-hold';
import { getUserClient } from '@/server/db/supabase';
import { HttpError, invalid, notFound } from '@/server/http/respond';
import { uuid } from '@/server/http/validate';
import { pptProjectView } from './project-service';
import { settlePptAfterPersist, type PptProjectRepo, type PptSchedule } from './projects';
import { buildPptx } from './render';
import { SupabasePptProjectRepo } from './repo-supabase';
import { getPptStorage, PPTX_MIME, pptObjectKey } from './storage';
import { templateById } from './templates';

const DAY_MS = 86_400_000;

/**
 * 每次请求新建仓库，不在模块顶层留 let 或可变槽（Q28-03，不进白名单）。
 * 两个实例要看见同一行，就共用 getUserClient 返回的那个客户端。
 */
export function generateRepoFor(req: Request): PptProjectRepo {
  if (process.env.PPT_REPO !== 'supabase') throw new Error('PPT_REPO is not supabase');
  return new SupabasePptProjectRepo(getUserClient(req));
}

const pagesRange = (field: string): never => {
  throw new HttpError('VALIDATION_ERROR', '页数需在 3–30 之间', { field, reason: 'pages_range' });
};

function clearGenerateFlag(flags: Record<string, boolean>) {
  if (!flags.generate) return { ...flags };
  const next = { ...flags };
  delete next.generate;
  return next;
}

/** 与 generatePpt 相同的校验和预扣。渲染放在 schedule（路由里是 after）里，结果只写仓库。 */
export async function generatePptFromRepo(
  ctx: Ctx,
  repo: PptProjectRepo,
  id: string,
  schedule: PptSchedule,
) {
  const projectId = uuid(id, 'projectId');
  const row = await repo.get(ctx.userId, projectId);
  if (!row) throw notFound();
  if (row.status === 'generating') return pptProjectView(row);
  if (!row.outline) throw invalid('outline', 'required');
  if (row.outline.length < 3 || row.outline.length > 30) pagesRange('outline');
  if (!row.templateSelected || !row.template_id) throw invalid('template_id', 'required');
  if (row.stale_flags.outline || row.stale_flags.template)
    throw invalid('stale_flags', 'needs_confirm');
  const skin = templateById(row.template_id);
  if (!skin) throw invalid('template_id', 'unknown');
  const pages = row.outline;
  const flags = row.stale_flags;
  const marked = await repo.update(ctx.userId, projectId, { status: 'generating', error: null });
  if (!marked) throw notFound();
  let hold: Awaited<ReturnType<typeof holdQuota>>;
  try {
    hold = await holdQuota(ctx, 'ppt_daily');
  } catch (e) {
    await repo.update(ctx.userId, projectId, { status: row.status, error: row.error });
    throw e;
  }
  const userId = ctx.userId;
  schedule(async () => {
    const started = ctx.clock.now().getTime();
    let success = false;
    try {
      const bytes = buildPptx(pages, skin);
      const key = pptObjectKey(userId, projectId);
      const storage = getPptStorage();
      if (storage) await storage.put(key, bytes, PPTX_MIME);
      const saved = await repo.update(userId, projectId, {
        status: 'succeeded',
        step: 'generate',
        error: null,
        file_key: key,
        file_expires_at: new Date(started + 30 * DAY_MS).toISOString(),
        download_url_expires_at: new Date(started + 7 * DAY_MS).toISOString(),
        stale_flags: clearGenerateFlag(flags),
      });
      if (!saved) throw new Error('ppt row missing');
      await settlePptAfterPersist(hold);
      success = true;
    } catch {
      // 行还没写成 succeeded。结算失败不进这里。
      await hold.release();
      await repo.update(userId, projectId, { status: 'failed', error: 'ppt.failed' });
    } finally {
      await trackServerEvent(ctx.repo, userId, 'ppt_generate', {
        page_count: pages.length,
        template_id: skin.id,
        success,
        duration_ms: Math.max(0, ctx.clock.now().getTime() - started),
      });
    }
  });
  return pptProjectView(marked);
}
