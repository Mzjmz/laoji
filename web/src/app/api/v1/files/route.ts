import '@/server/kb/deps';
import { getDeps, requireUser } from '@/server/kb/context';
import { handle, invalid, json, newRequestId } from '@/server/http/respond';
import { getResumeDeps, handleUpload } from '@/server/resume';
import { apiErrorResponse } from '@/server/resume/http';
import { listSharedResumes } from '@/server/resume/list';
import type { Purpose } from '@/server/resume/ports';

export const runtime = 'nodejs';
/** 同步解析 60s，再脱敏 30s。文档未规定更短时长，用平台上限 300s。 */
export const maxDuration = 300;
const PURPOSES: readonly Purpose[] = ['entry', 'reading', 'resume', 'jd'];

/** GET /files?purpose=resume。当前用户未删除且脱敏成功的共享简历。不看上传开关。 */
export const GET = handle(async (req: Request) => {
  const ctx = await requireUser(req, getDeps(req));
  const purpose = new URL(req.url).searchParams.get('purpose');
  if (purpose !== 'resume') throw invalid('purpose', 'enum');
  return json({ items: await listSharedResumes(ctx.userId) });
});

export const POST = handle(async (req: Request) => {
  // getDeps(req) 才会带上 RLS 用户客户端；不传 req 时 getProfile 抛错，登录用户会被收成 500
  const ctx = await requireUser(req, getDeps(req));
  const form = await req.formData().catch(() => null);
  const file = form?.get('file');
  if (!form || !(file instanceof File)) throw invalid('file', 'required');
  const p = String(form.get('purpose') ?? 'entry');
  if (!PURPOSES.includes(p as Purpose)) throw invalid('purpose', 'enum');
  const res = await handleUpload(await getResumeDeps(), {
    userId: ctx.userId,
    requestId: newRequestId(),
    purpose: p as Purpose,
    filename: file.name,
    body: new Uint8Array(await file.arrayBuffer()),
  });
  if (res.status !== 201) return apiErrorResponse(res);
  const r = res.body; // 按 openapi UploadFile 白名单返回，不回传原文、脱敏文本、存储路径
  return json(
    {
      id: r.id,
      purpose: r.purpose,
      filename: r.filename,
      mime: r.mime,
      size: r.size,
      parse_status: r.parse_status,
      extracted_text_len: r.extracted_text_len ?? 0,
      redact_status: r.redact_status,
      parse_fail_reason: r.parse_fail_reason,
      redact_fail_reason: r.redact_fail_reason,
      file_deleted_at: r.file_deleted_at,
      redacted_count: r.redacted_count,
    },
    201,
  );
});
