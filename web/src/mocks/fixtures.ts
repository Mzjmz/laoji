import type { components, operations } from '@/api/generated/schema';
import { TERMS_VERSION } from '@/lib/terms';
type S = components['schemas'];
export type JobCard = S['JobCard'];
export const ID = {
  space: '00000000-0000-4000-8000-000000000001',
  card: '00000000-0000-4000-8000-0000000000c1',
  entry: '00000000-0000-4000-8000-0000000000e1',
  ppt: '00000000-0000-4000-8000-0000000000f1',
};
export const now = () => new Date('2026-10-23T09:00:00Z').toISOString();
export function newJobCard(over: Partial<JobCard> = {}): JobCard {
  return {
    id: ID.card,
    title: '大数据开发工程师',
    company: '示例公司',
    has_resume: false,
    analyze_status: 'none',
    step_status: { breakdown: 'pending', match: 'pending', plan: 'pending' },
    questions_status: 'none',
    match_score: null,
    match_basis: null,
    confidence: null,
    progress: 0,
    // 未受理没有第五态。done = 没有可重试的失败步；重试只看 awaiting_retry。
    phase: 'done',
    updated_at: now(),
    jd_text: '（mock JD）',
    jd_file_id: null,
    resume_file_id: null,
    j14_free_regen_used: false,
    j14_free_pending: false,
    // 封闭 JobCard：列出的字段都要出现。未跑解析时这些是 openapi 的空值。
    redact_status: null,
    redact_fail_reason: null,
    self_intro: null,
    stale: false,
    last_error: null,
    breakdown: null,
    plan: null,
    match: null,
    generic_questions: false,
    questions: null,
    created_at: now(),
    ...over,
  } as JobCard;
}
type Ops = operations;
type Res<O extends keyof Ops> =
  Ops[O]['responses'] extends Record<200 | 201, { content: { 'application/json': infer T } }>
    ? T
    : Ops[O]['responses'] extends Record<200, { content: { 'application/json': infer T } }>
      ? T
      : Ops[O]['responses'] extends Record<201, { content: { 'application/json': infer T } }>
        ? T
        : never;
const SESSION: S['Session'] = {
  access_token: 'mock-token',
  refresh_token: 'mock-refresh',
  expires_at: 1893456000,
};

/** 通用桩：按 operationId 返回最小合法体（类型对照 openapi 生成物，改 openapi 后 typecheck 会提示）；未列出的返回 {}。 */
export const STUB: { [O in keyof Ops]?: Res<O> } = {
  getPublicConfig: {
    wechat_login_enabled: false,
    resume_upload_enabled: true,
    terms_version: TERMS_VERSION,
    feature_questions_enabled: false,
  },
  getMe: { id: 'u1', email: 'demo@example.com', nickname: '老己', onboarded: true } as Res<'getMe'>,
  listSpaces: [{ id: ID.space, name: '大数据开发', type: 'role' } as S['Space']],
  listCategories: [],
  listJobCards: { items: [], next_cursor: null },
  listEntries: { items: [] },
  listConversations: { items: [], next_cursor: null },
  listPptTemplates: [],
  search: { items: [], has_more: false, total: 0, mode_used: 'hybrid', degraded: false },
  getQuota: {
    date: '2026-10-23',
    reset_at: '2026-10-23T16:00:00Z',
    items: [
      { key: 'jobprep_daily', used: 2, reserved: 0, limit: 10, remaining: 8, warn80: false },
      { key: 'questions_daily', used: 0, reserved: 0, limit: 5, remaining: 5, warn80: false },
      { key: 'qa_daily', used: 15, reserved: 1, limit: 20, remaining: 4, warn80: false },
      { key: 'organize_daily', used: 4, reserved: 0, limit: 30, remaining: 26, warn80: false },
      { key: 'ppt_daily', used: 1, reserved: 0, limit: 3, remaining: 2, warn80: false },
      { key: 'export_daily', used: 1, reserved: 0, limit: 5, remaining: 4, warn80: false },
    ],
  },
  verifyOtp: { session: SESSION, is_new_user: false, onboarded: true },
  refreshSession: SESSION,
};
