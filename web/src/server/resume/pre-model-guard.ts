// 发送简历给模型之前的兜底。脱敏失败不是错误状态：丢掉简历，按无简历继续，计 1 次。
import { codePointLength } from '@/lib/code-point-length';
import { JD_MAX, JD_MIN, SELF_MAX } from '@/lib/prep/progress';
import type { Logger } from './safe-log';
import { isScannedPdf } from './scanned-pdf';
import { maskPiiPlaceholders, residual } from './redact';

export type RedactStatus = 'pending' | 'ok' | 'failed' | null;
export type RedactFailReason = 'timeout' | 'strong_rule_hit' | 'model_error';

export interface GuardResume {
  snapshot?: string | null;
  redactStatus?: RedactStatus;
  redactFailReason?: RedactFailReason | null;
  parseStatus?: 'pending' | 'done' | 'failed' | 'scanned_pdf' | null;
  pageCount?: number;
  extractedText?: string | null;
}

export interface GuardInput {
  jdText: string;
  selfIntro?: string | null;
  resume?: GuardResume | null;
}

type J6Field = 'jd_text' | 'self_intro';

export type GuardResult =
  | { ok: false; status: 400 | 422; code: 'VALIDATION_ERROR'; field: J6Field }
  | { ok: false; status: 422; code: 'SCANNED_PDF' }
  | { ok: false; status: 409; code: 'STATE_CONFLICT'; reason: 'redacting' }
  | {
      ok: true;
      saved: true;
      analyzeAs: 'resume' | 'no-resume';
      redact_status: RedactStatus;
      count: 1;
      resumeText: string | null;
      jdText: string;
      selfIntro: string | null;
      dropped: boolean;
      reason: RedactFailReason | null;
    };

export interface ModelPayload {
  resumeText: string | null;
  jdText: string;
  selfIntro: string | null;
  analyzeAs: 'resume' | 'no-resume';
}

function j6(field: J6Field, status: 400 | 422 = 422): GuardResult {
  return { ok: false, status, code: 'VALIDATION_ERROR', field };
}

/**
 * 岗位解析在调用模型之前的口径，与 prepareBreakdown 一致。
 * 分析调用方（runGuardedAnalysis）的 J6 与 SCANNED_PDF 仍是 422。脱敏进行中是 409。
 * JD 短于 50 个码点默认 400（岗位卡契约 details.field=jd_text）。分析入口传入 422，不改其状态码。
 * 脱敏失败或兜底仍命中时 resumeText 为 null，调用方不得把原文交给模型。
 */
export function guardResumeForModel(
  input: GuardInput,
  opt?: { shortJdStatus?: 400 | 422 },
): GuardResult {
  const jd = input.jdText ?? '';
  const jdLen = codePointLength(jd);
  if (jdLen < JD_MIN) return j6('jd_text', opt?.shortJdStatus ?? 400);
  if (jdLen > JD_MAX) return j6('jd_text');
  const selfRaw = input.selfIntro ?? null;
  if (selfRaw != null && selfRaw.length > SELF_MAX) return j6('self_intro');

  const resume = input.resume ?? null;
  if (resume) {
    const pages = resume.pageCount ?? 0;
    const extracted = resume.extractedText ?? '';
    if (resume.parseStatus === 'scanned_pdf' || (pages > 0 && isScannedPdf(extracted, pages))) {
      return { ok: false, status: 422, code: 'SCANNED_PDF' };
    }
    if (resume.redactStatus === 'pending' || resume.parseStatus === 'pending') {
      return { ok: false, status: 409, code: 'STATE_CONFLICT', reason: 'redacting' };
    }
  }

  const snapshot = resume?.snapshot?.length ? resume.snapshot : null;
  const leaked = snapshot != null && residual(snapshot) > 0;
  const failed = resume?.redactStatus === 'failed' || leaked;
  const jdText = maskPiiPlaceholders(jd);
  const selfIntro = selfRaw != null && selfRaw.length > 0 ? maskPiiPlaceholders(selfRaw) : null;

  if (failed) {
    const reason =
      resume?.redactStatus === 'failed'
        ? (resume.redactFailReason ?? 'strong_rule_hit')
        : 'strong_rule_hit';
    return {
      ok: true,
      saved: true,
      analyzeAs: 'no-resume',
      redact_status: 'failed',
      count: 1,
      resumeText: null,
      jdText,
      selfIntro,
      dropped: true,
      reason,
    };
  }

  const usable = resume?.redactStatus === 'ok' && snapshot != null;
  return {
    ok: true,
    saved: true,
    analyzeAs: usable ? 'resume' : 'no-resume',
    redact_status: usable ? 'ok' : null,
    count: 1,
    resumeText: usable ? snapshot : null,
    jdText,
    selfIntro,
    dropped: false,
    reason: null,
  };
}

/** 按兜底结果调用模型。丢掉简历时只记原因，载荷里没有简历文本。 */
export async function runGuardedAnalysis(
  input: GuardInput,
  model: (payload: ModelPayload) => void | Promise<void>,
  log?: Logger,
): Promise<GuardResult> {
  const decision = guardResumeForModel(input, { shortJdStatus: 422 });
  if (!decision.ok) return decision;
  if (decision.dropped && decision.reason) {
    log?.('resume_redact_guard_hit', { reason: decision.reason, code: 'RESUME_REDACT_FAILED' });
  }
  await model({
    resumeText: decision.resumeText,
    jdText: decision.jdText,
    selfIntro: decision.selfIntro,
    analyzeAs: decision.analyzeAs,
  });
  return decision;
}
