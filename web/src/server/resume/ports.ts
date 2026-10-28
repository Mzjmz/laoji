// BE-6 依赖端口：Supabase(service_role)/Storage/解析器由适配器注入，测试用内存替身
export type ParseStatus = 'pending' | 'done' | 'failed' | 'scanned_pdf';
export type RedactStatus = 'pending' | 'ok' | 'failed';
export type ParseFailReason = 'timeout' | 'unsupported' | 'scanned' | 'corrupt';
export type RedactFailReason = 'timeout' | 'strong_rule_hit' | 'model_error'; // model_error 仅预留，一期不写入
export type Purpose = 'entry' | 'reading' | 'resume' | 'jd';

export interface UploadFileRow {
  id: string;
  user_id: string;
  purpose: Purpose;
  filename: string;
  mime: string;
  size: number;
  storage_key: string;
  parse_status: ParseStatus;
  extracted_text: string | null;
  extracted_text_len: number | null;
  resume_text_redacted: string | null;
  redact_status: RedactStatus | null;
  redacted_count: number;
  parse_fail_reason: ParseFailReason | null;
  redact_fail_reason: RedactFailReason | null;
  file_deleted_at: string | null;
  resume_deleted_at: string | null;
  delete_attempts: number;
  created_at: string;
}

export interface ResumeRedactEventProps {
  upload_file_id: string;
  result: 'ok' | 'failed' | 'parse_failed';
  fail_reason: ParseFailReason | RedactFailReason | null;
  redacted_count: number | null;
}

export interface FileRepo {
  getConfigBool(key: 'resume_upload_enabled'): Promise<boolean>;
  insertUploadFile(row: Omit<UploadFileRow, 'id' | 'created_at'>): Promise<UploadFileRow>;
  updateUploadFile(
    userId: string,
    id: string,
    patch: Partial<UploadFileRow>,
  ): Promise<UploadFileRow>;
  getUploadFile(userId: string, id: string): Promise<UploadFileRow | null>;
  deleteUploadFileRow(userId: string, id: string): Promise<void>;
  /** 0003 resume_delete(p_user, p_file)：清空脱敏文本、写 resume_deleted_at、引用卡 resume_file_id 置 null */
  resumeDelete(userId: string, id: string): Promise<boolean>;
  /** redact_status='pending' 且 created_at 早于 cutoff 的简历 */
  findStalePending(cutoffIso: string, limit: number): Promise<UploadFileRow[]>;
  /** parse_status 为 failed 或 scanned_pdf、原文件未删、created_at 不晚于 cutoff（含整 24h） */
  findParseFailedOriginals(cutoffIso: string, limit: number): Promise<UploadFileRow[]>;
  /** redact_status=ok、原文件未删、created_at 不晚于 cutoff。脱敏成功但删除失败的 24h 兜底（AC-09-31） */
  findRedactOkOriginals(cutoffIso: string, limit: number): Promise<UploadFileRow[]>;
  insertEvent(e: {
    user_id: string;
    name: 'resume_redact_result';
    props: ResumeRedactEventProps;
  }): Promise<void>;
}

export interface FileStorage {
  put(key: string, body: Uint8Array, mime: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export class ParseError extends Error {
  constructor(readonly reason: 'corrupt' | 'unsupported') {
    super('parse failed');
  }
}
export interface TextParser {
  /** 只抽文本，图片丢弃；损坏抛 ParseError('corrupt') */
  parse(body: Uint8Array, mime: string): Promise<{ text: string; pageCount: number }>;
}
