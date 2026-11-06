import 'server-only';
import { isUuid } from '@/server/http/validate';

/** 兜底丢掉简历时的内部原因。不是分析埋点，不进附录 D。 */
export type ResumeRedactGuardReason = 'strong_rule_hit' | 'timeout' | 'residual';

const REASONS = new Set<ResumeRedactGuardReason>(['strong_rule_hit', 'timeout', 'residual']);

/** 同一次请求传同一个 scope（ctx）时只记一条。 */
const once = new WeakSet<object>();

/**
 * 内部结构化日志。只写 name、code、reason，以及可选的 job_card_id。
 * 不接收简历、JD 或自述。job_card_id 不是 UUID 时丢掉，避免原文混进这一列。
 */
export function logResumeRedactGuardHit(
  reason: ResumeRedactGuardReason,
  opts?: { jobCardId?: string | null; scope?: object },
): void {
  if (!REASONS.has(reason)) return;
  const scope = opts?.scope;
  if (scope) {
    if (once.has(scope)) return;
    once.add(scope);
  }
  const row: {
    name: 'resume_redact_guard_hit';
    code: 'RESUME_REDACT_FAILED';
    reason: ResumeRedactGuardReason;
    job_card_id?: string;
  } = {
    name: 'resume_redact_guard_hit',
    code: 'RESUME_REDACT_FAILED',
    reason,
  };
  const id = opts?.jobCardId;
  if (isUuid(id)) row.job_card_id = id;
  console.error(JSON.stringify(row));
}

/**
 * 建卡或改卡丢掉简历时的 reason。
 * 失败态沿用 timeout，其余失败记 strong_rule_hit。状态不是 failed、快照仍有残留时记 residual。
 */
export function resumeGuardReason(
  redactStatus: 'pending' | 'ok' | 'failed' | null,
  redactFailReason: 'timeout' | 'strong_rule_hit' | 'model_error' | null,
  leaked: boolean,
): ResumeRedactGuardReason {
  if (redactStatus === 'failed') {
    return redactFailReason === 'timeout' ? 'timeout' : 'strong_rule_hit';
  }
  return leaked ? 'residual' : 'strong_rule_hit';
}
