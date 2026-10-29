/**
 * POST /files。
 * job_card_id 可选：带上时，解析失败或脱敏中会写到那张卡。
 * 未删除的简历份数达到 resume_files_max 时拒绝。
 */
import { HttpResponse } from 'msw';
import { err } from '../utils';
import {
  JD_DEFAULT,
  RESUME_TEXT,
  activeResumes,
  armResumeSettle,
  cards,
  fileView,
  files,
  makeFile,
  scenarioOf,
  st,
  type FileRec,
} from './state';

function resumeCap() {
  return err(409, 'LIMIT_EXCEEDED', { key: 'resume_files', limit: st.resumeFilesMax });
}

function overResumeCap(purpose: FileRec['purpose']) {
  return purpose === 'resume' && activeResumes().length >= st.resumeFilesMax;
}

/** 读不到文件头时返回空串，调用方按不是 PDF 拒绝。 */
async function pdfMagic(file: File): Promise<string> {
  try {
    const head = new Uint8Array(await file.slice(0, 5).arrayBuffer());
    return String.fromCharCode(...head);
  } catch {
    return '';
  }
}

/** 可选的岗位卡。不存在就忽略，不因为这个字段失败。 */
function linkCard(cardId: string, notice: 'pending' | 'parse_failed', fileId: string | null) {
  if (!cardId) return;
  const rec = cards.get(cardId);
  if (!rec) return;
  rec.card.notice = notice;
  rec.card.has_resume = false;
  if (notice === 'pending' && fileId) rec.card.resume_file_id = fileId;
}

export async function upload(req: Request) {
  const scenario = scenarioOf(req);
  if (scenario === 'resume_upload_disabled') return err(403, 'RESUME_UPLOAD_DISABLED');
  if (scenario === 'redact_failed') {
    st.pendingNotice = 'redact_failed';
    const f = makeFile('resume', 'redact-failed.txt', 32, 'ok');
    f.redact_status = 'failed';
    f.redact_fail_reason = 'strong_rule_hit';
    f.extracted_text = null;
    f.resume_text_redacted = null;
    f.file_deleted_at = new Date(st.clock()).toISOString();
    files.set(f.id, f);
    return HttpResponse.json(fileView(f), { status: 201 });
  }
  const ct = req.headers.get('content-type') ?? '';
  if (!ct.includes('multipart/form-data')) {
    if (overResumeCap('resume')) return resumeCap();
    const f = makeFile('resume', 'mock.pdf', 100, 'ok');
    files.set(f.id, f);
    return HttpResponse.json(fileView(f), { status: 201 });
  }
  let fd: FormData;
  try {
    // clone：条目/读书要交给后面的知识库 mock，原请求体还得能再读一次。
    fd = await req.clone().formData();
  } catch {
    if (!st.uploadEnabled) return err(403, 'RESUME_UPLOAD_DISABLED');
    return err(400, 'VALIDATION_ERROR', { field: 'file' });
  }
  const purpose = String(fd.get('purpose') ?? 'entry') as FileRec['purpose'];
  // 没场景时，条目和读书的上传走 fe-b-knowledge（含每页少于 20 字的 PDF）。简历和 JD 仍在这里。
  if (!scenario && (purpose === 'entry' || purpose === 'reading')) return undefined;
  const rawCard = fd.get('job_card_id');
  const cardId = typeof rawCard === 'string' ? rawCard : '';
  const raw = fd.get('file');
  const file = raw instanceof File ? raw : null;
  const name = file?.name ?? 'upload.txt';
  const ext = (name.split('.').pop() ?? '').toLowerCase();
  if (purpose === 'resume' && !st.uploadEnabled) return err(403, 'RESUME_UPLOAD_DISABLED');
  if (!['pdf', 'md', 'txt'].includes(ext)) return err(415, 'UNSUPPORTED_FILE_TYPE', { ext });
  const size = file?.size ?? 0;
  if (size > 10 * 1024 * 1024) return err(413, 'PAYLOAD_TOO_LARGE');
  if (scenario === 'scanned' || (ext === 'pdf' && scenario === 'scanned_pdf'))
    return err(422, 'SCANNED_PDF');
  // 与服务端 validateFile 相同：扩展名是 pdf 时，前 5 字节必须是 %PDF-。
  if (ext === 'pdf' && (!file || (await pdfMagic(file)) !== '%PDF-')) {
    return err(415, 'UNSUPPORTED_FILE_TYPE', { ext });
  }
  if (overResumeCap(purpose)) return resumeCap();
  let text = '';
  if (file && typeof file.text === 'function') {
    try {
      text = await file.text();
    } catch {
      text = '';
    }
  }
  if (scenario === 'resume_then_ok' && purpose === 'resume') {
    const f = makeFile(purpose, name, size, 'pending');
    f.extracted_text = text || RESUME_TEXT;
    armResumeSettle(f);
    files.set(f.id, f);
    linkCard(cardId, 'pending', f.id);
    const linked = cards.get(cardId);
    if (linked) linked.card.redact_status = 'pending';
    return HttpResponse.json(fileView(f), { status: 201 });
  }
  if (scenario === 'parse_failed') {
    const f = makeFile(purpose, name, size, 'parse_failed');
    f.extracted_text = null;
    files.set(f.id, f);
    st.pendingNotice = 'parse_failed';
    linkCard(cardId, 'parse_failed', null);
    return HttpResponse.json(fileView(f), { status: 201 });
  }
  if (scenario === 'resume_pending') {
    const f = makeFile(purpose, name, size, 'pending');
    files.set(f.id, f);
    linkCard(cardId, 'pending', f.id);
    return HttpResponse.json(fileView(f), { status: 201 });
  }
  const f = makeFile(purpose, name, size, 'ok');
  f.extracted_text = text || (purpose === 'jd' ? JD_DEFAULT : RESUME_TEXT);
  if (purpose === 'resume') f.resume_text_redacted = f.extracted_text;
  files.set(f.id, f);
  return HttpResponse.json(fileView(f), { status: 201 });
}
