import { describe, expect, it } from 'vitest';
import { resolveError } from '@/lib/errors';
import { COPY, ERROR_TABLE, SOURCE_PROBLEMS } from '@/lib/generated/error-map';
import type { components } from '@/api/generated/schema';

type Code = components['schemas']['Error']['code'];
const ALL: Code[] = [
  'VALIDATION_ERROR',
  'TERMS_NOT_AGREED',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'ACCOUNT_DISABLED',
  'NOT_INVITED',
  'NOT_FOUND',
  'CONFLICT_NAME_EXISTS',
  'LIMIT_EXCEEDED',
  'STATE_CONFLICT',
  'PAYLOAD_TOO_LARGE',
  'UNSUPPORTED_FILE_TYPE',
  'SCANNED_PDF',
  'OTP_INVALID',
  'OTP_EXPIRED',
  'RATE_LIMITED',
  'QUOTA_EXCEEDED',
  'EMAIL_SEND_FAILED',
  'AI_UPSTREAM_ERROR',
  'AI_TIMEOUT',
  'AI_CIRCUIT_OPEN',
  'FEATURE_DISABLED',
  'RESUME_REDACT_FAILED',
  'RETRY_LIMIT',
  'RETRY_EXPIRED',
  'TASK_IN_PROGRESS',
  'RESUME_UPLOAD_DISABLED',
  'GONE',
  'INTERNAL_ERROR',
];

describe('错误码映射（来源 docs/spec/error-codes.json）', () => {
  it('openapi 全部 29 个错误码都在对照表里', () => {
    const inTable = new Set(ERROR_TABLE.map((r) => r.code));
    expect(ALL.filter((c) => !inTable.has(c))).toEqual([]);
  });
  it('对照表引用的 key 全在 PRD 附录 F', () => {
    expect(SOURCE_PROBLEMS).toEqual([]);
  });
  it('每个错误码都能解析到附录 F 文案', () => {
    for (const code of ALL) {
      const r = resolveError({ code, message: '' });
      expect(COPY[r.key]).toBeTruthy();
    }
  });
  const cases: [Code, Record<string, unknown>, Parameters<typeof resolveError>[1], string][] = [
    ['RESUME_UPLOAD_DISABLED', {}, 'prep', 'prep.resume_upload_disabled'],
    ['ACCOUNT_DISABLED', {}, 'default', 'auth.account_disabled'],
    ['CONFLICT_NAME_EXISTS', {}, 'space', 'space.name_exists'],
    ['UNAUTHORIZED', {}, 'default', 'common.session_expired'],
    ['FORBIDDEN', {}, 'default', 'common.not_found'],
    ['INTERNAL_ERROR', {}, 'default', 'common.error'],
    ['GONE', { reason: 'file_deleted' }, 'ppt', 'ppt.file_deleted'],
    ['GONE', { reason: 'entry_closed' }, 'ppt', 'ppt.link_expired'],
    ['GONE', {}, 'export', 'export.link_expired'],
    ['QUOTA_EXCEEDED', { kind: 'jobprep_daily' }, 'prep', 'quota.exhausted'],
    ['TASK_IN_PROGRESS', { phase: 'running' }, 'prep', 'prep.task_in_progress'],
    ['RETRY_LIMIT', { scope: 'card' }, 'prep', 'prep.retry_limit_card'],
    ['RETRY_LIMIT', { scope: 'user' }, 'prep', 'prep.retry_limit_user'],
    ['RETRY_EXPIRED', {}, 'prep', 'prep.retry_expired'],
    ['RATE_LIMITED', { scope: 'jobprep' }, 'prep', 'prep.too_fast'],
    ['RATE_LIMITED', {}, 'default', 'auth.rate_limited'],
    ['AI_CIRCUIT_OPEN', {}, 'prep', 'prep.circuit_open'],
    ['AI_CIRCUIT_OPEN', {}, 'qa', 'ai.circuit_open'],
    ['AI_UPSTREAM_ERROR', {}, 'qa', 'qa.interrupted'],
    ['AI_TIMEOUT', {}, 'organize', 'organize.timeout'],
    ['SCANNED_PDF', {}, 'resume', 'prep.resume_parse_failed'],
    ['LIMIT_EXCEEDED', {}, 'job_cards', 'prep.job_cards_full'],
    ['RESUME_REDACT_FAILED', {}, 'prep', 'prep.resume_redact_failed'],
  ];
  it.each(cases)('%s %j @%s → %s', (code, details, ctx, key) => {
    expect(resolveError({ code, message: '', details }, ctx).key).toBe(key);
  });
  it('OTP_INVALID 填入剩余次数', () => {
    expect(
      resolveError({ code: 'OTP_INVALID', message: '', details: { remaining_attempts: 3 } }).text,
    ).toBe('验证码错误，还可尝试 3 次');
  });
});
