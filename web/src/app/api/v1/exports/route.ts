import '@/server/kb/deps';
import { after } from 'next/server';
import { resolveExportPorts } from '@/server/export/runtime';
import { guardExportIp, guardExportUser } from '@/server/export/guard';
import { createExport } from '@/server/export/service';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, json, readJson } from '@/server/http/respond';

function schedule(task: () => Promise<void>): void {
  after(async () => {
    try {
      await task();
    } catch {
      console.error(JSON.stringify({ code: 'EXPORT_JOB_FAILED' }));
    }
  });
}

/** POST /exports：202 + queued。打包在响应发出后由 after() 执行。 */
export const runtime = 'nodejs';
/** 打包在 after() 里跑完才结束本次调用。文档未规定更短时长，用平台上限 300s。 */
export const maxDuration = 300;
export const POST = handle(async (req: Request) => {
  await guardExportIp(req, 'post');
  const ctx = await requireUser(req, getDeps(req));
  await guardExportUser(ctx.userId, 'post');
  const job = await createExport(ctx, await readJson(req), schedule, await resolveExportPorts());
  return json(job, 202);
});
