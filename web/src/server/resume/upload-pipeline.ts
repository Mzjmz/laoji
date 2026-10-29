// BE-6 POST /files 主流程：开关 → 校验 → 存储 → 解析(60s) → 扫描件 → 脱敏(30s)+兜底 → 清原文/删原文件 → 埋点(终态一次)
import { onRedactStatusWritten } from '@/server/prep/match';
import { jobCardIdsForResumeFile, writeMatchRedact } from '@/server/prep/match-service';
import { apiError, type ApiError } from './errors';
import type {
  FileRepo,
  FileStorage,
  Purpose,
  TextParser,
  UploadFileRow,
  ResumeRedactEventProps,
} from './ports';
import { ParseError } from './ports';
import { redact, residual, type SkipKind } from './redact';
import { isScannedPdf } from './scanned-pdf';
import { PARSE_TIMEOUT_MS, REDACT_TIMEOUT_MS, StepTimeoutError, withTimeout } from './timeout';
import { validateFile } from './validate';
import type { Logger } from './safe-log';

export interface PipelineDeps {
  repo: FileRepo;
  storage: FileStorage;
  parser: TextParser;
  log: Logger;
  /** Storage 路径须以 `${userId}/` 开头（0006 storage_owner_read） */
  newKey: (userId: string) => string;
  redactSkip?: SkipKind[];
  parseTimeoutMs?: number;
  redactTimeoutMs?: number;
  /** 测试用：替换脱敏实现以模拟超时 */
  redactImpl?: typeof redact;
}
export interface UploadInput {
  userId: string;
  requestId: string;
  purpose: Purpose;
  filename: string;
  body: Uint8Array;
}
export type UploadOutcome = { status: 201; body: UploadFileRow } | ApiError;

/** 删除原文件；失败只累加 delete_attempts，交每日 cron 兜底（L11） */
export async function removeOriginal(
  deps: Pick<PipelineDeps, 'repo' | 'storage' | 'log'>,
  row: UploadFileRow,
): Promise<UploadFileRow> {
  try {
    await deps.storage.remove(row.storage_key);
    return await deps.repo.updateUploadFile(row.user_id, row.id, {
      file_deleted_at: new Date().toISOString(),
    });
  } catch {
    deps.log('resume_file_delete_failed', { upload_file_id: row.id, user_id: row.user_id });
    return deps.repo.updateUploadFile(row.user_id, row.id, {
      delete_attempts: row.delete_attempts + 1,
    });
  }
}

export async function emitRedactEvent(
  repo: FileRepo,
  userId: string,
  props: ResumeRedactEventProps,
): Promise<void> {
  await repo.insertEvent({ user_id: userId, name: 'resume_redact_result', props });
}

/**
 * 简历 redact 终态已经写入之后。每张引用该文件的岗位卡先落状态，再按 redact_status 查出后通知一次。
 * 上传流水线和每日清扫共用。顺序与 setMatchRedact 相同：ok 用留下的那一笔预留跑匹配；failed 只释放，不跑。
 */
export async function notifyRedactWritten(
  userId: string,
  fileId: string,
  status: 'ok' | 'failed',
): Promise<void> {
  const linked = await jobCardIdsForResumeFile(userId, fileId);
  for (const jobCardId of linked) await writeMatchRedact(jobCardId, status, userId);
  const ready = new Set(await jobCardIdsForResumeFile(userId, fileId, status));
  for (const jobCardId of linked) {
    if (!ready.has(jobCardId)) continue;
    await onRedactStatusWritten(jobCardId, status);
  }
}

export async function handleUpload(deps: PipelineDeps, input: UploadInput): Promise<UploadOutcome> {
  const { repo, log } = deps;
  const isResume = input.purpose === 'resume';
  const ctx = { user_id: input.userId, request_id: input.requestId, task: 'BE-6' };

  if (isResume && !(await repo.getConfigBool('resume_upload_enabled')))
    return apiError(403, 'RESUME_UPLOAD_DISABLED', 'resume upload disabled');

  const v = validateFile(input.filename, input.body.byteLength, input.body.slice(0, 8));
  if (!v.ok)
    return apiError(
      v.status,
      v.code,
      v.code === 'PAYLOAD_TOO_LARGE' ? 'file too large' : 'unsupported file type',
    );

  const key = deps.newKey(input.userId);
  await deps.storage.put(key, input.body, v.mime);
  let row = await repo.insertUploadFile({
    user_id: input.userId,
    purpose: input.purpose,
    filename: input.filename,
    mime: v.mime,
    size: input.body.byteLength,
    storage_key: key,
    parse_status: 'pending',
    extracted_text: null,
    extracted_text_len: null,
    resume_text_redacted: null,
    redact_status: null,
    redacted_count: 0,
    parse_fail_reason: null,
    redact_fail_reason: null,
    file_deleted_at: null,
    resume_deleted_at: null,
    delete_attempts: 0,
  });
  const fid = { ...ctx, upload_file_id: row.id };

  // 1) 解析（60s）
  let parsed: { text: string; pageCount: number };
  const t0 = Date.now();
  try {
    parsed = await withTimeout('parse', deps.parseTimeoutMs ?? PARSE_TIMEOUT_MS, () =>
      deps.parser.parse(input.body, v.mime),
    );
  } catch (e) {
    const reason =
      e instanceof StepTimeoutError ? 'timeout' : e instanceof ParseError ? e.reason : 'corrupt';
    row = await repo.updateUploadFile(row.user_id, row.id, {
      parse_status: 'failed',
      parse_fail_reason: reason,
    });
    log('file_parse_failed', { ...fid, reason, ms: Date.now() - t0 });
    if (isResume)
      await emitRedactEvent(repo, input.userId, {
        upload_file_id: row.id,
        result: 'parse_failed',
        fail_reason: reason,
        redacted_count: null,
      });
    return { status: 201, body: row }; // 原文件 ≤24h 由 cron 删除
  }

  // 2) 扫描件
  if (v.mime === 'application/pdf' && isScannedPdf(parsed.text, parsed.pageCount)) {
    row = await repo.updateUploadFile(row.user_id, row.id, {
      parse_status: 'scanned_pdf',
      parse_fail_reason: 'scanned',
    });
    log('file_scanned_pdf', { ...fid, code: 'SCANNED_PDF' });
    if (isResume)
      await emitRedactEvent(repo, input.userId, {
        upload_file_id: row.id,
        result: 'parse_failed',
        fail_reason: 'scanned',
        redacted_count: null,
      });
    return apiError(422, 'SCANNED_PDF', 'scanned pdf not supported');
  }

  if (!isResume) {
    row = await repo.updateUploadFile(row.user_id, row.id, {
      parse_status: 'done',
      extracted_text: parsed.text,
      extracted_text_len: parsed.text.length,
    });
    return { status: 201, body: row };
  }

  // 3) 简历脱敏（30s 同步计时）；原文只短暂存在 extracted_text，终态一律清空
  row = await repo.updateUploadFile(row.user_id, row.id, {
    parse_status: 'done',
    extracted_text: parsed.text,
    extracted_text_len: parsed.text.length,
    redact_status: 'pending',
  });
  const t1 = Date.now();
  let failReason: 'timeout' | 'strong_rule_hit' | null = null;
  let redacted: { text: string; count: number } | null = null;
  try {
    const impl = deps.redactImpl ?? redact;
    redacted = await withTimeout('redact', deps.redactTimeoutMs ?? REDACT_TIMEOUT_MS, () =>
      impl(parsed.text, { skip: deps.redactSkip }),
    );
    if (residual(redacted.text) > 0) failReason = 'strong_rule_hit';
  } catch {
    failReason = 'timeout';
  }

  if (failReason || !redacted) {
    const reason = failReason ?? 'timeout';
    row = await repo.updateUploadFile(row.user_id, row.id, {
      redact_status: 'failed',
      redact_fail_reason: reason,
      extracted_text: null,
      resume_text_redacted: null,
    });
    row = await removeOriginal(deps, row);
    log('resume_redact_failed', {
      ...fid,
      code: 'RESUME_REDACT_FAILED',
      reason,
      ms: Date.now() - t1,
    });
    await emitRedactEvent(repo, input.userId, {
      upload_file_id: row.id,
      result: 'failed',
      fail_reason: reason,
      redacted_count: null,
    });
    await notifyRedactWritten(input.userId, row.id, 'failed');
    // 公开契约是 201 + redact_status=failed。RESUME_REDACT_FAILED 只出现在上面的内部日志。
    return { status: 201, body: row };
  }

  row = await repo.updateUploadFile(row.user_id, row.id, {
    redact_status: 'ok',
    resume_text_redacted: redacted.text,
    redacted_count: redacted.count,
    extracted_text: null,
  });
  row = await removeOriginal(deps, row);
  log('resume_redact_ok', { ...fid, redacted_count: redacted.count, ms: Date.now() - t1 });
  await emitRedactEvent(repo, input.userId, {
    upload_file_id: row.id,
    result: 'ok',
    fail_reason: null,
    redacted_count: redacted.count,
  });
  await notifyRedactWritten(input.userId, row.id, 'ok');
  return { status: 201, body: row };
}
