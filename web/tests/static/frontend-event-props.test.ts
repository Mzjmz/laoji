/**
 * T54-07：只读对账。FRONTEND_EVENTS 每个事件的 props ⊆ 服务端 EVENT_WHITELIST ∩ 附录 D 冻结表。
 * 不改白名单。多余 / 缺失写在断言里，失败时 vitest 打出完整清单。
 * 已知缺口：quota_blocked_click、achievement_placeholder_click 不在服务端白名单，指向 T54-04 / T54-05。
 * 服务端事件与附录 D 的对账是 T53-04，本文件不重复。
 */
import { describe, expect, it } from 'vitest';
import { FRONTEND_EVENTS, type FrontendEvent } from '@/lib/track';
import { EVENT_WHITELIST } from '@/server/kb/events/whitelist';

/**
 * 附录 D 上报方为前端的事件（PRD v2.7 当前版附录 D 事件表冻结）。
 * question_expand / question_mark 两侧都是 category、status。
 * ppt_generate 由服务端写入，不在这张前端表里。
 */
const APPENDIX_D_CLIENT: Record<string, readonly string[]> = {
  page_view: ['page'],
  login_click: ['method'],
  login_success: ['method'],
  login_fail: ['fail_reason'],
  wechat_login_placeholder_click: ['page', 'device', 'is_new_visitor'],
  onboarding_complete: ['roles', 'skipped'],
  search: ['mode', 'result_count', 'latency_ms'],
  qa_feedback: ['value', 'answer_id', 'job_card_id'],
  question_expand: ['category', 'status'],
  question_mark: ['category', 'status'],
  checklist_item_check: ['job_card_id', 'checklist_item_id'],
  checklist_to_entry: ['job_card_id', 'checklist_item_id'],
  ppt_step_enter: ['step'],
  quota_blocked_click: ['key'],
  achievement_placeholder_click: ['position'],
};

/** 服务端白名单还没有这两条。调用点分别等 T54-04、T54-05，本单不改隐私白名单。 */
const KNOWN_ABSENT: Record<string, string> = {
  quota_blocked_click: 'T54-04',
  achievement_placeholder_click: 'T54-05',
};

type Row = { event: string; props: string[] };
type Allowed = { event: string; ticket: string; props: string[] };

function same(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const right = new Set(b);
  return a.every((item) => right.has(item));
}

export function reconcileFrontendEvents(): {
  extra: Row[];
  missing: Row[];
  allowlisted: Allowed[];
} {
  const extra: Row[] = [];
  const missing: Row[] = [];
  const allowlisted: Allowed[] = [];

  for (const [name, feProps] of Object.entries(FRONTEND_EVENTS) as [
    FrontendEvent,
    readonly string[],
  ][]) {
    const appendix = APPENDIX_D_CLIENT[name];
    const spec = EVENT_WHITELIST[name];
    const ticket = KNOWN_ABSENT[name];
    if (!spec || spec.source === 'server') {
      if (ticket && appendix && same(feProps, appendix)) {
        allowlisted.push({ event: name, ticket, props: [...feProps] });
        continue;
      }
      extra.push({ event: name, props: [...feProps] });
      continue;
    }
    if (!appendix) {
      extra.push({ event: name, props: [...feProps] });
      continue;
    }
    const allowed = new Set(spec.props.filter((prop) => appendix.includes(prop)));
    const surplus = feProps.filter((prop) => !allowed.has(prop));
    const absent = [...allowed].filter((prop) => !feProps.includes(prop)).sort();
    if (surplus.length > 0) extra.push({ event: name, props: surplus });
    if (absent.length > 0) missing.push({ event: name, props: absent });
  }

  for (const name of Object.keys(APPENDIX_D_CLIENT)) {
    if (name in FRONTEND_EVENTS) continue;
    missing.push({ event: name, props: [...APPENDIX_D_CLIENT[name]] });
  }

  return { extra, missing, allowlisted };
}

describe('FRONTEND_EVENTS 与服务端白名单、附录 D', () => {
  it('question_expand 与 question_mark 的 props 都是 category、status', () => {
    expect([...FRONTEND_EVENTS.question_expand]).toEqual(['category', 'status']);
    expect([...FRONTEND_EVENTS.question_mark]).toEqual(['category', 'status']);
    expect([...EVENT_WHITELIST.question_expand.props]).toEqual(['category', 'status']);
    expect([...EVENT_WHITELIST.question_mark.props]).toEqual(['category', 'status']);
    expect([...APPENDIX_D_CLIENT.question_expand]).toEqual(['category', 'status']);
    expect([...APPENDIX_D_CLIENT.question_mark]).toEqual(['category', 'status']);
  });

  it('每个事件的 props 都落在服务端白名单与附录 D 的交集里，并列出多余与缺失', () => {
    const report = reconcileFrontendEvents();
    expect(report.extra, `多余 ${JSON.stringify(report.extra)}`).toEqual([]);
    expect(report.missing, `缺失 ${JSON.stringify(report.missing)}`).toEqual([]);
    expect(report.allowlisted, `已知缺口 ${JSON.stringify(report.allowlisted)}`).toEqual([
      { event: 'quota_blocked_click', ticket: 'T54-04', props: ['key'] },
      { event: 'achievement_placeholder_click', ticket: 'T54-05', props: ['position'] },
    ]);
  });
});
