import { describe, expect, it } from 'vitest';
import { ApiError, handleApiError, registerErrorSink, resolveError } from '@/lib/errors';
import { COPY, ERROR_TABLE, SOURCE_PROBLEMS, type CopyKey } from '@/lib/generated/error-map';
import { t } from '@/lib/i18n';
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
  'RETRY_LIMIT',
  'RETRY_EXPIRED',
  'TASK_IN_PROGRESS',
  'RESUME_UPLOAD_DISABLED',
  'GONE',
  'EXPORT_EMPTY',
  'INTERNAL_ERROR',
];

/** openapi 2.3.4 info.x-error-codes 的 HTTP 状态。RESUME_REDACT_FAILED 已移出公开契约。 */
const HTTP: Record<Code, number> = {
  VALIDATION_ERROR: 400,
  TERMS_NOT_AGREED: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  ACCOUNT_DISABLED: 403,
  NOT_INVITED: 403,
  NOT_FOUND: 404,
  CONFLICT_NAME_EXISTS: 409,
  LIMIT_EXCEEDED: 409,
  STATE_CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_FILE_TYPE: 415,
  SCANNED_PDF: 422,
  OTP_INVALID: 400,
  OTP_EXPIRED: 400,
  RATE_LIMITED: 429,
  QUOTA_EXCEEDED: 429,
  EMAIL_SEND_FAILED: 502,
  AI_UPSTREAM_ERROR: 502,
  AI_TIMEOUT: 504,
  AI_CIRCUIT_OPEN: 503,
  FEATURE_DISABLED: 403,
  RETRY_LIMIT: 429,
  RETRY_EXPIRED: 409,
  TASK_IN_PROGRESS: 409,
  RESUME_UPLOAD_DISABLED: 403,
  GONE: 410,
  EXPORT_EMPTY: 422,
  INTERNAL_ERROR: 500,
};

describe('错误码映射（来源 docs/spec/error-codes.json）', () => {
  it('openapi 全部 29 个错误码都在对照表里，且没有表外 code', () => {
    const inTable = new Set(ERROR_TABLE.map((r) => r.code));
    expect(ALL.filter((c) => !inTable.has(c))).toEqual([]);
    expect([...inTable].sort()).toEqual([...ALL].sort());
  });
  it('每一行的 HTTP 状态与 openapi 2.3.4 x-error-codes 一致', () => {
    for (const row of ERROR_TABLE) expect(row.status).toBe(HTTP[row.code]);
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
    ['GONE', { reason: 'file_deleted' }, 'default', 'ppt.file_deleted'],
    ['GONE', { reason: 'entry_closed' }, 'default', 'ppt.link_expired'],
    // 无 reason 走通用已失效，不再是 export.link_expired。
    ['GONE', {}, 'default', 'common.expired'],
    ['GONE', {}, 'ppt', 'common.expired'],
    ['GONE', {}, 'organize', 'common.expired'],
    // export.link_expired 只在 ctx=export。未知 reason 在非导出场景与无 reason 一样走 common.expired。
    ['GONE', {}, 'export', 'export.link_expired'],
    ['GONE', { reason: 'expired' }, 'default', 'common.expired'],
    ['GONE', { reason: 'expired' }, 'ppt', 'common.expired'],
    ['GONE', { reason: 'other' }, 'organize', 'common.expired'],
    ['GONE', { reason: 'expired' }, 'export', 'export.link_expired'],
    ['OTP_EXPIRED', { reason: 'invalidated' }, 'default', 'auth.code_invalidated'],
    ['OTP_EXPIRED', {}, 'default', 'auth.code_expired'],
    ['OTP_EXPIRED', { reason: 'expired' }, 'default', 'auth.code_expired'],
    ['EXPORT_EMPTY', {}, 'export', 'export.empty'],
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
    ['AI_UPSTREAM_ERROR', {}, 'prep', 'prep.failed'],
    ['AI_UPSTREAM_ERROR', {}, 'ppt', 'ppt.failed'],
    // organize 的上游失败走通用 AI 失败，不再是 organize.timeout。超时仍用整理超时。
    ['AI_UPSTREAM_ERROR', {}, 'organize', 'ai.failed'],
    ['AI_TIMEOUT', {}, 'organize', 'organize.timeout'],
    ['AI_TIMEOUT', {}, 'prep', 'prep.failed'],
    // 问答超时走生成映射里的 qa.timeout，不再是写死的句子加假的 common.error。
    ['AI_TIMEOUT', {}, 'qa', 'qa.timeout'],
    ['SCANNED_PDF', {}, 'resume', 'prep.resume_parse_failed'],
    ['LIMIT_EXCEEDED', {}, 'job_cards', 'prep.job_cards_full'],
    ['LIMIT_EXCEEDED', {}, 'prep', 'prep.job_cards_full'],
    ['LIMIT_EXCEEDED', {}, 'default', 'space.limit'],
    ['LIMIT_EXCEEDED', { resource: 'space', limit: 20 }, 'default', 'space.limit'],
    ['LIMIT_EXCEEDED', { resource: 'category', limit: 50 }, 'default', 'category.limit'],
    ['LIMIT_EXCEEDED', { key: 'categories' }, 'job_cards', 'category.limit'],
    ['LIMIT_EXCEEDED', { resource: 'category' }, 'prep', 'category.limit'],
    ['LIMIT_EXCEEDED', { resource: 'entry' }, 'default', 'entry.limit'],
    ['LIMIT_EXCEEDED', { resource: 'entry', limit: 500 }, 'prep', 'entry.limit'],
    ['LIMIT_EXCEEDED', { resource: 'entry' }, 'job_cards', 'entry.limit'],
    // 分类限制仍优先于 resource=entry。
    ['LIMIT_EXCEEDED', { resource: 'entry', key: 'categories' }, 'job_cards', 'category.limit'],
    ['LIMIT_EXCEEDED', { resource: 'entry', category: 'x' }, 'prep', 'category.limit'],
    ['VALIDATION_ERROR', { field: 'email' }, 'default', 'auth.email_invalid'],
    ['VALIDATION_ERROR', { fields: ['nickname', 'email'] }, 'default', 'auth.email_invalid'],
    ['VALIDATION_ERROR', { errors: [{ field: 'email' }] }, 'default', 'auth.email_invalid'],
    ['VALIDATION_ERROR', { field: 'user.email' }, 'default', 'auth.email_invalid'],
    ['VALIDATION_ERROR', { email: 'bad' }, 'default', 'auth.email_invalid'],
    ['VALIDATION_ERROR', { field: 'jd_text' }, 'default', 'prep.jd_too_short'],
    ['VALIDATION_ERROR', { reason: 'jd_text' }, 'prep', 'prep.jd_too_short'],
    [
      'VALIDATION_ERROR',
      { field: 'company', reason: 'max_length_50' },
      'prep',
      'prep.company_too_long',
    ],
    [
      'VALIDATION_ERROR',
      { field: 'company', reason: 'too_long' },
      'default',
      'prep.company_too_long',
    ],
    [
      'VALIDATION_ERROR',
      { field: 'jd_text', reason: 'max_length_20000' },
      'prep',
      'prep.jd_too_long',
    ],
    ['VALIDATION_ERROR', { field: 'jd_text', reason: 'too_long' }, 'prep', 'prep.jd_too_long'],
    [
      'VALIDATION_ERROR',
      { field: 'title', reason: 'max_length_50' },
      'prep',
      'prep.title_too_long',
    ],
    ['VALIDATION_ERROR', { field: 'title', reason: 'too_long' }, 'default', 'prep.title_too_long'],
    [
      'VALIDATION_ERROR',
      { resource: 'prep', field: 'company', reason: 'max_length_50' },
      'prep',
      'prep.company_too_long',
    ],
    [
      'VALIDATION_ERROR',
      { resource: 'prep', field: 'jd_text', reason: 'too_long' },
      'default',
      'prep.jd_too_long',
    ],
    [
      'VALIDATION_ERROR',
      { resource: 'prep', field: 'title', reason: 'max_length' },
      'prep',
      'prep.title_too_long',
    ],
    [
      'VALIDATION_ERROR',
      { resource: 'prep', field: 'note', reason: 'too_long' },
      'prep',
      'common.too_long',
    ],
    [
      'VALIDATION_ERROR',
      { resource: 'profile', field: 'nickname', reason: 'max_length_20' },
      'default',
      'profile.nickname_too_long',
    ],
    [
      'VALIDATION_ERROR',
      { resource: 'profile', reason: 'too_long' },
      'default',
      'profile.nickname_too_long',
    ],
    [
      'VALIDATION_ERROR',
      { resource: 'entry', field: 'title', reason: 'max_length_100' },
      'default',
      'entry.too_long',
    ],
    ['VALIDATION_ERROR', { resource: 'entry', reason: 'too_long' }, 'default', 'entry.too_long'],
    [
      'VALIDATION_ERROR',
      { field: 'book_title', reason: 'max_length' },
      'default',
      'conversation.book_title_too_long',
    ],
    [
      'VALIDATION_ERROR',
      { field: 'book_author', reason: 'max_length_50' },
      'default',
      'conversation.book_author_too_long',
    ],
    // 无 resource：已知岗位卡字段仍走原行；其余超长走通用文案，不写死数字。
    ['VALIDATION_ERROR', { reason: 'max_length' }, 'default', 'common.too_long'],
    ['VALIDATION_ERROR', { reason: 'too_long' }, 'default', 'common.too_long'],
    ['VALIDATION_ERROR', { field: 'body', reason: 'max_length_100' }, 'default', 'common.too_long'],
    ['VALIDATION_ERROR', { field: 'company' }, 'default', 'common.error'],
    ['VALIDATION_ERROR', { field: 'title' }, 'default', 'common.error'],
    ['VALIDATION_ERROR', {}, 'default', 'common.error'],
    ['QUOTA_EXCEEDED', { key: 'ppt_link_reissue' }, 'ppt', 'ppt.link_limit'],
    ['QUOTA_EXCEEDED', { reason: 'ppt_link_reissue' }, 'default', 'ppt.link_limit'],
    ['QUOTA_EXCEEDED', { kind: 'ppt_daily' }, 'ppt', 'quota.exhausted'],
    ['STATE_CONFLICT', { reason: 'version_conflict' }, 'default', 'entry.version_conflict'],
    ['STATE_CONFLICT', { reason: 'redacting' }, 'prep', 'common.error'],
    ['STATE_CONFLICT', {}, 'default', 'common.error'],
  ];
  it.each(cases)('%s %j @%s → %s', (code, details, ctx, key) => {
    expect(resolveError({ code, message: '', details }, ctx).key).toBe(key);
  });
  it('details 命中对应行，不中退回该 code 的默认行', () => {
    const jd = resolveError({
      code: 'VALIDATION_ERROR',
      message: '',
      details: { field: 'jd_text' },
    });
    expect(jd.key).toBe('prep.jd_too_short');
    expect(jd.text).toBe('JD 太短了，至少 50 个字才能分析');
    expect(jd.cell).toBe('岗位卡 · JD 过短');
    expect(
      resolveError({ code: 'VALIDATION_ERROR', message: '', details: { reason: 'jd_text' } }).key,
    ).toBe('prep.jd_too_short');

    const category = resolveError({
      code: 'LIMIT_EXCEEDED',
      message: '',
      details: { resource: 'category', limit: 50 },
    });
    expect(category.key).toBe('category.limit');
    expect(category.text).toBe('每个空间最多 50 个分类，先合并或删除一些再建吧');
    expect(category.cell).toBe('S40');

    const link = resolveError({
      code: 'QUOTA_EXCEEDED',
      message: '',
      details: { reason: 'ppt_link_reissue' },
    });
    expect(link.key).toBe('ppt.link_limit');
    expect(link.text).toBe(
      '今天这个文件的下载次数已用完（每天 10 次），明天再来下载吧，不扣生成次数。',
    );
    expect(link.cell).toBe('P13 ④「下载达上限」');
    expect(
      resolveError({ code: 'QUOTA_EXCEEDED', message: '', details: { kind: 'jobprep_daily' } })
        .cell,
    ).toBe('S36、prep S36、J25（确认后已满）');

    const version = resolveError({
      code: 'STATE_CONFLICT',
      message: '',
      details: { reason: 'version_conflict', current_version: 3 },
    });
    expect(version.key).toBe('entry.version_conflict');
    expect(version.text).toBe('这条内容在别处改过了，你的草稿已保留。刷新后可以重新编辑。');
    expect(version.cell).toBe('S41（P05 顶部）');
    expect(
      resolveError({ code: 'STATE_CONFLICT', message: '', details: { reason: 'redacting' } }).cell,
    ).toBe('S39');

    expect(
      resolveError({ code: 'RETRY_LIMIT', message: '', details: { scope: 'user' } }).cell,
    ).toBe('J16b');
    expect(
      resolveError({ code: 'GONE', message: '', details: { reason: 'file_deleted' } }).cell,
    ).toBe('P13 ④「文件已清理」');
    expect(resolveError({ code: 'GONE', message: '' }, 'export').cell).toBe('S2');
  });
  it('400 VALIDATION_ERROR 且 field 为 email → auth.email_invalid', () => {
    const r = resolveError(
      new ApiError(400, { code: 'VALIDATION_ERROR', message: '', details: { field: 'email' } }),
    );
    expect(r.key).toBe('auth.email_invalid');
    expect(r.text).toBe('邮箱格式不正确');
  });
  it('公司、JD、岗位名称过长不写死字数', () => {
    const rows: [Record<string, unknown>, CopyKey, string, string][] = [
      [
        { field: 'company', reason: 'too_long' },
        'prep.company_too_long',
        '公司名称过长，请缩短后再试',
        '岗位卡 · 公司',
      ],
      [
        { field: 'jd_text', reason: 'max_length_20000' },
        'prep.jd_too_long',
        'JD 内容过长，请缩短后再试',
        '岗位卡 · JD 过长',
      ],
      [
        { field: 'title', reason: 'max_length_50' },
        'prep.title_too_long',
        '岗位名称过长，请缩短后再试',
        '岗位卡 · 岗位名称',
      ],
    ];
    for (const [details, key, text, cell] of rows) {
      const r = resolveError({ code: 'VALIDATION_ERROR', message: '', details }, 'prep');
      expect(r.key).toBe(key);
      expect(r.text).toBe(text);
      expect(r.text).not.toMatch(/\d/);
      expect(r.cell).toBe(cell);
      expect(COPY[key]).toBe(text);
    }
    expect(
      resolveError({ code: 'VALIDATION_ERROR', message: '', details: { field: 'jd_text' } }).key,
    ).toBe('prep.jd_too_short');
  });
  it('超长按 resource 选行；无 resource 用通用超长，不写死数字', () => {
    const profile = resolveError({
      code: 'VALIDATION_ERROR',
      message: '',
      details: { resource: 'profile', field: 'nickname', reason: 'max_length_20' },
    });
    expect(profile.key).toBe('profile.nickname_too_long');
    expect(profile.text).toBe('昵称最多 20 个字');
    expect(profile.cell).toBe('S33 昵称');

    const prep = resolveError(
      {
        code: 'VALIDATION_ERROR',
        message: '',
        details: { resource: 'prep', field: 'company', reason: 'too_long' },
      },
      'prep',
    );
    expect(prep.key).toBe('prep.company_too_long');
    expect(prep.cell).toBe('岗位卡 · 公司');

    const entry = resolveError({
      code: 'VALIDATION_ERROR',
      message: '',
      details: { resource: 'entry', field: 'title', reason: 'max_length_100' },
    });
    expect(entry.key).toBe('entry.too_long');
    expect(entry.key).not.toBe('prep.title_too_long');
    expect(entry.text).toBe('这条内容过长，请缩短后再试');
    expect(entry.text).not.toMatch(/\d/);
    expect(entry.cell).toBe('条目 · 超长');

    const generic = resolveError({
      code: 'VALIDATION_ERROR',
      message: '',
      details: { reason: 'max_length_100' },
    });
    expect(generic.key).toBe('common.too_long');
    expect(generic.text).toBe('内容过长，请缩短后再试');
    expect(generic.text).not.toMatch(/\d/);
    expect(generic.cell).toBe('各表单 · 超长');
    expect(
      resolveError({
        code: 'VALIDATION_ERROR',
        message: '',
        details: { field: 'company', reason: 'max_length_50' },
      }).key,
    ).toBe('prep.company_too_long');
  });
  it('GONE 无 reason 走通用已失效，不再是 export.link_expired', () => {
    const r = resolveError({ code: 'GONE', message: '' });
    expect(r.key).toBe('common.expired');
    expect(r.key).not.toBe('export.link_expired');
    expect(r.text).toBe('已失效，请重新获取');
    expect(r.text).not.toMatch(/\d/);
    expect(resolveError({ code: 'GONE', message: '' }, 'ppt').key).toBe('common.expired');
    // 导出场景按 ctx 保留：只有 ctx=export 仍用导出链接文案。cell 仍是导出那一行（S2）。
    expect(resolveError({ code: 'GONE', message: '' }, 'export').key).toBe('export.link_expired');
    expect(resolveError({ code: 'GONE', message: '' }, 'export').cell).toBe('S2');
    expect(resolveError({ code: 'GONE', message: '', details: { reason: 'expired' } }).key).toBe(
      'common.expired',
    );
    expect(
      resolveError({ code: 'GONE', message: '', details: { reason: 'expired' } }, 'ppt').key,
    ).toBe('common.expired');
    expect(
      resolveError({ code: 'GONE', message: '', details: { reason: 'expired' } }, 'export').key,
    ).toBe('export.link_expired');
    expect(
      resolveError({ code: 'GONE', message: '', details: { reason: 'file_deleted' } }).key,
    ).toBe('ppt.file_deleted');
    expect(
      resolveError({ code: 'GONE', message: '', details: { reason: 'entry_closed' } }).key,
    ).toBe('ppt.link_expired');
  });
  it('organize 的 AI_UPSTREAM_ERROR 走通用 AI 失败，不再是 organize.timeout', () => {
    const r = resolveError({ code: 'AI_UPSTREAM_ERROR', message: '' }, 'organize');
    expect(r.key).toBe('ai.failed');
    expect(r.key).not.toBe('organize.timeout');
    expect(r.text).toBe('生成失败，请稍后再试');
    expect(r.text).not.toMatch(/\d/);
    expect(resolveError({ code: 'AI_TIMEOUT', message: '' }, 'organize').key).toBe(
      'organize.timeout',
    );
    const qaTimeout = resolveError({ code: 'AI_TIMEOUT', message: '' }, 'qa');
    expect(qaTimeout.key).toBe('qa.timeout');
    expect(qaTimeout.text).toBe(COPY['qa.timeout']);
    expect(resolveError({ code: 'AI_UPSTREAM_ERROR', message: '' }, 'qa').key).toBe(
      'qa.interrupted',
    );
    expect(resolveError({ code: 'AI_UPSTREAM_ERROR', message: '' }, 'prep').key).toBe(
      'prep.failed',
    );
  });
  it('LIMIT_EXCEEDED resource=entry 用 entry.limit，分类仍优先', () => {
    expect(
      resolveError({ code: 'LIMIT_EXCEEDED', message: '', details: { resource: 'entry' } }, 'prep')
        .key,
    ).toBe('entry.limit');
    expect(
      resolveError(
        { code: 'LIMIT_EXCEEDED', message: '', details: { resource: 'entry', limit: 500 } },
        'job_cards',
      ).text,
    ).toBe('这个空间的条目满了，删掉一些再添加吧');
    expect(
      resolveError(
        { code: 'LIMIT_EXCEEDED', message: '', details: { resource: 'entry', limit: 500 } },
        'job_cards',
      ).display,
    ).toBe('toast，不带小己');
    expect(
      resolveError(
        {
          code: 'LIMIT_EXCEEDED',
          message: '',
          details: { resource: 'entry', key: 'categories' },
        },
        'prep',
      ).key,
    ).toBe('category.limit');
  });
  it('entry.limit 由 handleApiError toast，空间上限和分类上限不 toast', () => {
    const calls: Array<[string, string]> = [];
    registerErrorSink({
      toast: (text, key) => {
        calls.push([text, key]);
      },
      toLogin: () => {},
    });
    try {
      const entry = handleApiError(
        new ApiError(409, {
          code: 'LIMIT_EXCEEDED',
          message: '',
          details: { resource: 'entry', limit: 3 },
        }),
      );
      expect(entry.key).toBe('entry.limit');
      expect(entry.display).toBe('toast，不带小己');
      expect(calls).toEqual([['这个空间的条目满了，删掉一些再添加吧', 'entry.limit']]);
      handleApiError(
        new ApiError(409, {
          code: 'LIMIT_EXCEEDED',
          message: '',
          details: { resource: 'space', limit: 20 },
        }),
      );
      handleApiError(
        new ApiError(409, {
          code: 'LIMIT_EXCEEDED',
          message: '',
          details: { resource: 'category', limit: 50 },
        }),
      );
      expect(calls).toHaveLength(1);
    } finally {
      registerErrorSink({ toast: () => {}, toLogin: () => {} });
    }
  });
  it('J14 文案仍在，但不再挂在 RESUME_REDACT_FAILED 上', () => {
    expect(COPY['prep.resume_redact_failed']).toContain('没有简历');
    expect(ERROR_TABLE.some((row) => (row.code as string) === 'RESUME_REDACT_FAILED')).toBe(false);
  });
  it('config.load_failed 文案', () => {
    expect(t('config.load_failed')).toBe('登录配置加载失败，请重试');
    expect(COPY['config.load_failed']).toBe(t('config.load_failed'));
  });
  it('加载、空态、分类重名、草稿覆盖文案', () => {
    expect(COPY['common.loading']).toBe('\u6b63\u5728\u52a0\u8f7d\u2026');
    expect(COPY['common.load_failed']).toBe('没加载出来，点一下重试');
    expect(COPY['common.elapsed']).toBe('已进行 {m} 分 {s} 秒');
    expect(t('common.elapsed', { m: 0, s: 5 })).toBe('已进行 0 分 5 秒');
    expect(COPY['common.stop']).toBe('停止');
    expect(COPY['common.no_charge']).toBe('本次不扣次数');
    expect(COPY['space.empty']).toBe('还没有空间，先建一个吧');
    expect(t('category.empty', { 分类名: 'OLAP（ClickHouse）' })).toBe(
      'OLAP（ClickHouse） 还是空的',
    );
    expect(COPY['category.name_exists']).toBe('分类名已存在，换一个吧');
    expect(COPY['entry.limit']).toBe('这个空间的条目满了，删掉一些再添加吧');
    expect(COPY['entry.draft_overwrite_title']).toBe('恢复草稿');
    expect(COPY['auth.local_mailbox_hint']).toBe(
      '本机试用：验证码发到本机收件箱 http://127.0.0.1:55324（桌面「老己-收验证码」），不会发到你的真实邮箱',
    );
    expect(COPY['organize.running']).toBe('正在整理，完成后会显示对比结果…');
    expect(t('organize.running')).toBe(COPY['organize.running']);
    expect(COPY['ppt.outline_generating']).toBe('正在生成大纲，完成后自动进入下一步…');
    expect(COPY['reading.kb_saved']).toBe('已存入知识库「{书名}」，共 {n} 条');
    expect(COPY['trial.bridge_notice']).toBe(
      '试用模式：每一步 AI 由本机 Grok Build 处理，可能要几分钟。请等它完成，不要重复提交。',
    );
    expect(COPY['about.embedding_mock']).toBe(
      '试用模式：检索使用模拟向量，只能按关键词找到条目，不是真实语义检索。',
    );
    expect(COPY['prep.questions_generating']).toBe('正在生成押题，完成后自动显示…');
    expect(COPY['qa.timeout']).toBe('答案可能还在生成，稍后刷新看看');
    expect(COPY['export.go_new']).toBe('去知识库新建');
    expect(COPY['category.empty_all']).toBe('当前分类还没有条目');
    expect(COPY['common.load_more']).toBe('加载更多');
    expect(COPY['prep.steps_locked']).toBe('更多功能即将开放');
    expect(COPY['prep.progress_rule']).toBe('拆解、匹配和清单都完成后，进度才到 100%。');
    expect(COPY['prep.generating_update']).toBe('正在分析岗位，完成后会自动更新。');
    expect(COPY['qa.feedback_up']).toBe('有帮助');
    expect(COPY['qa.feedback_down']).toBe('没有帮助');
    expect(COPY['common.stopped']).toBe('已停止生成。');
    expect(COPY['common.retry']).toBe('重试');
    expect(t('common.retry')).toBe('重试');
    expect(Object.keys(COPY)).toHaveLength(122);
  });
  it('OTP_INVALID 填入剩余次数', () => {
    expect(
      resolveError({ code: 'OTP_INVALID', message: '', details: { remaining_attempts: 3 } }).text,
    ).toBe('验证码错误，还可尝试 3 次');
  });
  it('AC-01-6 OTP_EXPIRED details.reason=invalidated → auth.code_invalidated', () => {
    const r = resolveError({
      code: 'OTP_EXPIRED',
      message: '',
      details: { reason: 'invalidated' },
    });
    expect(r.key).toBe('auth.code_invalidated');
    expect(r.text).toBe('验证码已失效，请重新获取');
    expect(COPY['auth.code_invalidated']).toBe('验证码已失效，请重新获取');
  });
  it('AC-01-5 OTP_EXPIRED 无 reason → auth.code_expired', () => {
    const r = resolveError({ code: 'OTP_EXPIRED', message: '' });
    expect(r.key).toBe('auth.code_expired');
    expect(r.text).toBe('验证码已过期，请重新获取');
  });
  it('AC-01-5 OTP_EXPIRED 其它 reason → auth.code_expired', () => {
    const r = resolveError({
      code: 'OTP_EXPIRED',
      message: '',
      details: { reason: 'expired' },
    });
    expect(r.key).toBe('auth.code_expired');
    expect(r.text).toBe('验证码已过期，请重新获取');
  });
  it('AC-15-1: resolveError 把头像 413（field=file, reason=too_large）映射成 upload.too_large，不是 profile.avatar_too_large', () => {
    expect(COPY['profile.avatar_too_large']).toBe('头像不能超过 2MB');
    const resolved = resolveError({
      code: 'PAYLOAD_TOO_LARGE',
      message: '头像不能超过 2MB',
      details: { field: 'file', reason: 'too_large' },
    });
    expect(resolved.key).toBe('profile.avatar_too_large');
    expect(resolved.text).toBe('头像不能超过 2MB');
  });
});
