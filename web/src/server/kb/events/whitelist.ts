/**
 * 埋点白名单（PRD v2.7.3 附录 D；BE3-疑问裁定 §3）。改白名单 = 改隐私口径，必须走 PR 与评审。
 * client：前端可经 POST /events 上报；server：仅服务端记录（客户端上报会被丢弃）。
 */
export type EventSource = 'client' | 'server' | 'both';
export interface EventSpec {
  source: EventSource;
  props: readonly string[];
}

/** 附录 D 公共属性（ts、user_id、anonymous_id 由服务端/行字段承载，不进 props）。 */
export const COMMON_PROPS = ['session_id', 'page', 'device', 'browser', 'app_version'] as const;

const c = (...props: string[]): EventSpec => ({ source: 'client', props });
const s = (...props: string[]): EventSpec => ({ source: 'server', props });
const b = (...props: string[]): EventSpec => ({ source: 'both', props });
const ENTRY = ['source_type', 'split_count', 'confirmed_count', 'duration_ms', 'success'];
const JD = ['job_card_id', 'duration_ms', 'skill_count', 'fail_reason'];

export const EVENT_WHITELIST: Readonly<Record<string, EventSpec>> = {
  page_view: c('page'),
  login_click: c('method'),
  login_success: c('method'),
  login_code_send: s('result', 'email_domain'),
  login_fail: c('fail_reason'),
  wechat_login_placeholder_click: c('page', 'device', 'is_new_visitor'),
  onboarding_complete: c('roles', 'skipped'),
  space_create: s('type'),
  category_create: s('type'),
  entry_create: s(...ENTRY),
  entry_ai_organize: s(...ENTRY),
  entry_confirm: s(...ENTRY),
  search: c('mode', 'result_count', 'latency_ms'),
  qa_ask: s('scope', 'citation_count', 'no_kb_hit', 'status'),
  qa_answer: s('scope', 'citation_count', 'no_kb_hit', 'status'),
  // AC-08-9：仅服务端。一条消息一条，props 只有这三个字段，不带正文。
  cite_invalid: s('message_id', 'entry_id', 'reason'),
  qa_feedback: c('value', 'answer_id', 'job_card_id'),
  chat_send: s('use_kb'),
  jobcard_create: s('job_card_id', 'source', 'has_resume', 'has_self_intro', 'jd_len_bucket'),
  jd_analyze_done: s(...JD),
  jd_analyze_fail: s(...JD),
  skill_match_done: s('job_card_id', 'score_bucket', 'basis', 'gap_count', 'evidence_count'),
  questions_generate: s('job_card_id', 'question_count', 'generic'),
  question_expand: c('category', 'status'),
  question_mark: c('category', 'status'),
  checklist_item_check: c('job_card_id', 'checklist_item_id'),
  checklist_to_entry: c('job_card_id', 'checklist_item_id'),
  ppt_download_link: s('result'),
  reading_session_create: s('has_file'),
  ppt_step_enter: c('step'),
  ppt_generate: b('page_count', 'template_id', 'success', 'duration_ms'),
  reading_to_kb: s('entry_count'),
  export_md: s('scope', 'entry_count', 'success'),
  jd_analyze_step_fail: s('step', 'fail_reason'),
  jd_analyze_step_retry: s('step', 'fail_reason', 'job_card_id'),
  evidence_validation: s('dropped_count', 'kept_count'),
  resume_redact_result: s('upload_file_id', 'result', 'fail_reason', 'redacted_count'),
  prep_retry_limit: s('job_card_id', 'scope'),
  j14_free_regen_used: s('job_card_id'),
  // PRD v2.7.4 附录 D：job_card_id、kind、step。kind 是配额种类，不是 step。
  late_result_discarded: s('job_card_id', 'kind', 'step'),
  // 附录 D：配额提醒与用尽。props 只有这三项，不含剩余次数或正文。
  quota_warn: s('key', 'used', 'limit'),
  quota_hit: s('key', 'used', 'limit'),
  // 附录 D：次数用尽后前端仍点击。props 只有 key。
  quota_blocked_click: c('key'),
  // 附录 D：成就占位点击。position 只有「知识园丁」或「成就墙」，不含数字或等级。
  achievement_placeholder_click: c('position'),
};

const MAX_STR = 64;
/** PRD：JD 最短 50 个码点。塞进允许键里的更长字符串当正文丢掉。 */
const JD_MIN = 50;
/**
 * AC-09-13：这些键是 JD / 简历 / 自述 / 题目 / 正文。
 * 即使以后误加进白名单，也不进 props。has_resume、jd_len_bucket、question_count 不在此列。
 */
const BODY_KEYS = new Set([
  'jd',
  'jd_text',
  'resume',
  'resume_text',
  'resume_snapshot',
  'self_intro',
  'question',
  'question_text',
  'questions',
  'content',
  'content_md',
  'text',
  'prompt',
  'query',
]);
/** 面试准备全流程会写到的事件。公共属性里的长字符串同样按正文丢掉。 */
const PREP_EVENTS = new Set([
  'jobcard_create',
  'jd_analyze_done',
  'jd_analyze_fail',
  'skill_match_done',
  'questions_generate',
  'question_expand',
  'question_mark',
  'checklist_item_check',
  'checklist_to_entry',
  'jd_analyze_step_fail',
  'jd_analyze_step_retry',
  'evidence_validation',
  'resume_redact_result',
  'prep_retry_limit',
  'j14_free_regen_used',
  'late_result_discarded',
]);
/** 短于 8 个码点的片段不当针，避免误伤 paste、partial、self 这类枚举。 */
const SECRET_MIN = 8;

function scalar(v: unknown): boolean {
  return (
    (typeof v === 'number' && Number.isFinite(v)) ||
    typeof v === 'boolean' ||
    v === null ||
    (typeof v === 'string' && [...v].length <= MAX_STR)
  );
}

function longBody(v: unknown): boolean {
  if (typeof v === 'string') return [...v].length >= JD_MIN;
  if (Array.isArray(v)) return v.some((item) => longBody(item));
  return false;
}

/**
 * 调用方声明的 JD / 简历 / 自述。值里含这些原文就丢掉（含塞进 fail_reason 的短自述）。
 * 不改非字符串。白名单过滤仍在后面。
 */
export function omitPrepSecrets(
  props: Record<string, unknown>,
  secrets: readonly string[],
): Record<string, unknown> {
  const needles = [...new Set(secrets.filter((s) => [...s].length >= SECRET_MIN))];
  if (needles.length === 0) return props;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props)) {
    if (typeof v === 'string' && needles.some((n) => v.includes(n))) continue;
    if (
      Array.isArray(v) &&
      v.some((item) => typeof item === 'string' && needles.some((n) => item.includes(n)))
    ) {
      continue;
    }
    out[k] = v;
  }
  return out;
}

/**
 * 按事件白名单过滤 props：只留白名单键 + 公共属性；值只允许标量（字符串 ≤64 字）或标量短数组（如 roles），
 * 其余丢弃，防止正文进入埋点。未知事件返回 null。
 */
export function filterEventProps(
  name: string,
  props: Record<string, unknown>,
  from: 'client' | 'server',
): Record<string, unknown> | null {
  const spec = EVENT_WHITELIST[name];
  if (!spec) return null;
  if (from === 'client' && spec.source === 'server') return null;
  const allowed = new Set<string>([...spec.props, ...COMMON_PROPS]);
  const prep = PREP_EVENTS.has(name);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props)) {
    if (!allowed.has(k) || BODY_KEYS.has(k)) continue;
    // 注入的 JD（≥50 码点）不能留在 source、fail_reason、page 这类允许键上。
    if (prep && longBody(v)) continue;
    if (scalar(v) || (Array.isArray(v) && v.length <= 10 && v.every(scalar))) out[k] = v;
  }
  return out;
}
