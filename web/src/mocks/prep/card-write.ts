/**
 * 新建和编辑岗位卡时写入 JD、自述和简历。
 * 简历还在脱敏时，卡片 notice=pending，解析会被拒绝。
 */
import { jdLengthIssue } from '@/lib/prep/progress';
import { err } from '../utils';
import { JD_DEFAULT, files, iso, st, syncSettlingResume, type Rec } from './state';

export function attachResume(rec: Rec, fileId: string | null) {
  if (!fileId) {
    rec.card.resume_file_id = null;
    rec.card.has_resume = false;
    return null;
  }
  const f = files.get(fileId);
  if (!f || f.purpose !== 'resume' || f.resume_deleted_at)
    return err(400, 'VALIDATION_ERROR', { field: 'resume_file_id' });
  if (f.settleAt != null) {
    rec.card.resume_file_id = f.id;
    syncSettlingResume(rec);
    return null;
  }
  if (f.redact_status === 'pending' || f.parse_status === 'pending') {
    rec.card.resume_file_id = f.id;
    rec.card.has_resume = false;
    rec.card.notice = 'pending';
    return null;
  }
  if (f.parse_status === 'failed' || f.parse_status === 'scanned_pdf') {
    rec.card.resume_file_id = null;
    rec.card.has_resume = false;
    rec.card.notice = 'parse_failed';
    return null;
  }
  if (f.redact_status === 'failed') {
    rec.card.resume_file_id = null;
    rec.card.has_resume = false;
    rec.card.notice = 'redact_failed';
    rec.card.redact_status = 'failed';
    rec.hadRedact = true;
    return null;
  }
  const hadAnalysis = rec.card.analyze_status === 'ready' || rec.card.analyze_status === 'partial';
  const wasRedact = rec.card.notice === 'redact_failed' || rec.hadRedact;
  rec.card.resume_file_id = f.id;
  rec.card.has_resume = true;
  rec.card.redact_status = 'ok';
  rec.snapshot = f.resume_text_redacted;
  if (wasRedact && !rec.card.j14_free_regen_used) rec.card.notice = 'updated_free';
  else if (hadAnalysis) rec.card.notice = 'updated';
  else rec.card.notice = null;
  return null;
}

export function applyInput(rec: Rec, b: Record<string, unknown>, creating: boolean) {
  const c = rec.card;
  if (b.title != null) c.title = String(b.title);
  if (b.company !== undefined) c.company = b.company == null ? null : String(b.company);
  if (b.jd_text != null) c.jd_text = String(b.jd_text);
  else if (creating) c.jd_text = JD_DEFAULT;
  if (b.jd_file_id != null) {
    const f = files.get(String(b.jd_file_id));
    c.jd_file_id = String(b.jd_file_id);
    if (f?.extracted_text && b.jd_text == null) c.jd_text = f.extracted_text;
  }
  if (b.self_intro !== undefined) c.self_intro = b.self_intro == null ? null : String(b.self_intro);
  if (b.resume_file_id !== undefined) {
    const bad = attachResume(rec, b.resume_file_id == null ? null : String(b.resume_file_id));
    if (bad) return bad;
  } else if (creating && st.pendingNotice) {
    c.notice = st.pendingNotice;
    if (st.pendingNotice === 'redact_failed') {
      rec.hadRedact = true;
      c.redact_status = 'failed';
    }
    st.pendingNotice = null;
    c.has_resume = false;
  }
  if (!creating) c.stale = true;
  c.updated_at = iso();
  if (creating && c.jd_text && jdLengthIssue(c.jd_text))
    return err(400, 'VALIDATION_ERROR', { field: 'jd_text' });
  return null;
}
