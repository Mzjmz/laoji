/**
 * 面试准备 HTTP handlers。
 * /config/public 只给出 job_cards_max、resume_files_max 两个整数上限。
 * 没有 HEAD /files/{fileId}。
 */
import { http, HttpResponse, type HttpHandler } from 'msw';
import type { PrepChecklistItem } from '@/lib/prep/types';
import { stickyWarn80 } from '@/lib/quota-warn';
import { TERMS_VERSION } from '@/lib/terms';
import { STUB } from '../fixtures';
import { err, MOCK_BASE } from '../utils';
import { applyInput } from './card-write';
import { fillQuestions } from './content';
import { advance, gate, retryStep, startAnalysis } from './run';
import {
  blankRec,
  browserFeature,
  cards,
  files,
  iso,
  noteBrowserFeatures,
  publish,
  pushEvent,
  readJson,
  release,
  scenarioOf,
  shanghaiDate,
  st,
  summary,
  syncSettlingResume,
  validate,
  jobprepWarn80,
  lenBucket,
} from './state';
import { upload } from './upload';

const p = (path: string) => MOCK_BASE + path;

/** GET /quota 的 organize/ppt/export 与 fixtures 同一条记录。remaining = limit − (used + reserved)，warn80 随 schema。 */
function fixtureQuota(key: 'organize_daily' | 'ppt_daily' | 'export_daily') {
  const item = STUB.getQuota?.items?.find((row) => row.key === key);
  if (
    !item ||
    item.used === undefined ||
    item.reserved === undefined ||
    item.limit === undefined ||
    item.remaining === undefined
  ) {
    throw new Error(`quota fixture missing ${key}`);
  }
  const remaining = Math.max(0, item.limit - (item.used + item.reserved));
  return {
    key,
    used: item.used,
    reserved: item.reserved,
    limit: item.limit,
    remaining,
    warn80: item.warn80 ?? false,
  };
}

/** PATCH checklist 与 server itemsOf（checklist.ts:199-210）对齐：上限、trim 后的 id、重复、done 必须是布尔。 */
function checklistOf(raw: unknown, prev: PrepChecklistItem[]) {
  if (!Array.isArray(raw))
    return err(400, 'VALIDATION_ERROR', { field: 'items', reason: 'must_be_array' });
  if (raw.length > 50)
    return err(400, 'VALIDATION_ERROR', { field: 'items', reason: 'max_items_50' });
  const items: PrepChecklistItem[] = [];
  const seen = new Set<string>();
  for (const row of raw) {
    if (!row || typeof row !== 'object' || Array.isArray(row))
      return err(400, 'VALIDATION_ERROR', { field: 'id', reason: 'must_be_object' });
    const it = row as {
      id?: unknown;
      text?: unknown;
      done?: unknown;
      target_category_id?: unknown;
    };
    if (typeof it.id !== 'string' || it.id.trim().length < 1)
      return err(400, 'VALIDATION_ERROR', { field: 'id', reason: 'required' });
    const id = it.id.trim();
    if (seen.has(id)) return err(400, 'VALIDATION_ERROR', { field: 'id', reason: 'duplicate' });
    seen.add(id);
    if (it.done !== undefined && typeof it.done !== 'boolean')
      return err(400, 'VALIDATION_ERROR', { field: 'done', reason: 'must_be_boolean' });
    const old = prev.find((x) => x.id === id);
    items.push({
      id,
      text: String(it.text ?? old?.text ?? ''),
      done: it.done === true,
      target_category_id:
        it.target_category_id === undefined
          ? (old?.target_category_id ?? null)
          : it.target_category_id == null
            ? null
            : String(it.target_category_id),
    });
  }
  return items;
}

/** 面试准备自己的场景。对不上就放行，让后面的 /quota handler 回答。 */
const PREP_SCENARIOS = new Set([
  'circuit_open',
  'low_conf',
  'parse_failed',
  'quota_exhausted',
  'redact_failed',
  'redacting',
  'resume_pending',
  'resume_then_ok',
  'resume_upload_disabled',
  'retry_expired',
  'retry_limit_card',
  'retry_limit_user',
  'scanned',
  'scanned_pdf',
  'step1_fail',
  'step2_fail',
  'step3_fail',
  'task_in_progress',
  'too_fast',
]);

/** 加载时的 jobprep 计数。reset 回到这组数；偏离表示本线正在记配额。 */
const quotaBase = { used: st.used, reserved: st.reserved, limit: st.limit };

function prepOwnsQuota(request: Request) {
  const scenario = scenarioOf(request);
  if (scenario) return PREP_SCENARIOS.has(scenario);
  return (
    st.used !== quotaBase.used || st.reserved !== quotaBase.reserved || st.limit !== quotaBase.limit
  );
}

export const prepHandlers: HttpHandler[] = [
  http.get(p('/config/public'), ({ request }) => {
    noteBrowserFeatures(request);
    return HttpResponse.json({
      wechat_login_enabled: false,
      resume_upload_enabled: st.uploadEnabled,
      terms_version: TERMS_VERSION,
      feature_questions_enabled: st.questions,
      job_cards_max: st.cardsMax,
      resume_files_max: st.resumeFilesMax,
    });
  }),
  http.get(p('/quota'), ({ request }) => {
    if (!prepOwnsQuota(request)) return undefined;
    // quota_exhausted 只改这一次 GET 的展示：used=上限、remaining=0，页面走 S36。
    // 不写 st。没带头的 GET 和 mockPrep.quota() 仍是真实账本。
    const exhausted = scenarioOf(request) === 'quota_exhausted';
    const used = exhausted ? st.limit : st.used;
    const reserved = exhausted ? 0 : st.reserved;
    return HttpResponse.json({
      date: shanghaiDate(st.clock()),
      reset_at: '2026-10-23T16:00:00Z',
      items: [
        {
          key: 'jobprep_daily',
          used,
          reserved,
          limit: st.limit,
          remaining: exhausted ? 0 : Math.max(0, st.limit - st.used - st.reserved),
          warn80: jobprepWarn80(),
        },
        { key: 'questions_daily', used: 0, reserved: 0, limit: 5, remaining: 5, warn80: false },
        {
          key: 'qa_daily',
          used: 15,
          reserved: 1,
          limit: 20,
          remaining: 4,
          warn80: stickyWarn80(15, 20, false),
        },
        fixtureQuota('organize_daily'),
        fixtureQuota('ppt_daily'),
        fixtureQuota('export_daily'),
      ],
    });
  }),
  http.get(p('/job-cards'), () => {
    for (const rec of cards.values()) syncSettlingResume(rec);
    const items = [...cards.values()]
      .map((r) => summary(publish(r)))
      .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
    return HttpResponse.json({ items, next_cursor: null });
  }),
  http.post(p('/job-cards'), async ({ request }) => {
    noteBrowserFeatures(request);
    // RESUME_UPLOAD_DISABLED 只用于 POST /files。该场景下建卡仍是 201。
    if (cards.size >= st.cardsMax)
      return err(409, 'LIMIT_EXCEEDED', { key: 'job_cards', limit: st.cardsMax });
    const b = await readJson(request);
    const bad = validate(b, true);
    if (bad) return bad;
    const rec = blankRec();
    const applied = applyInput(rec, b, true);
    if (applied) return applied;
    cards.set(rec.card.id!, rec);
    pushEvent('jobcard_create', {
      job_card_id: rec.card.id!,
      source: b.jd_file_id ? 'file' : 'paste',
      has_resume: !!rec.card.has_resume,
      has_self_intro: !!rec.card.self_intro,
      jd_len_bucket: lenBucket(rec.card.jd_text?.length ?? 0),
    });
    return HttpResponse.json(publish(rec), { status: 201 });
  }),
  http.get(p('/job-cards/:jobCardId'), ({ params }) => {
    const rec = cards.get(String(params.jobCardId));
    if (!rec) return err(404, 'NOT_FOUND');
    syncSettlingResume(rec);
    advance(rec);
    return HttpResponse.json(publish(rec));
  }),
  http.patch(p('/job-cards/:jobCardId'), async ({ params, request }) => {
    const rec = cards.get(String(params.jobCardId));
    if (!rec) return err(404, 'NOT_FOUND');
    const b = await readJson(request);
    const bad = validate(b, false);
    if (bad) return bad;
    const applied = applyInput(rec, b, false);
    if (applied) return applied;
    return HttpResponse.json(publish(rec));
  }),
  http.delete(p('/job-cards/:jobCardId'), ({ params }) => {
    const id = String(params.jobCardId);
    const rec = cards.get(id);
    if (!rec) return err(404, 'NOT_FOUND');
    release(rec, 'card_deleted');
    cards.delete(id);
    return new HttpResponse(null, { status: 204 });
  }),
  http.post(p('/job-cards/:jobCardId/breakdown'), ({ params, request }) => {
    const scenario = scenarioOf(request);
    const blocked = gate(scenario);
    if (blocked) return blocked;
    const rec = cards.get(String(params.jobCardId));
    if (!rec) return err(404, 'NOT_FOUND');
    if (scenario === 'redact_failed') rec.card.redact_fail_reason = 'strong_rule_hit';
    return startAnalysis(rec, scenario);
  }),
  http.post(p('/job-cards/:jobCardId/match'), ({ params, request }) => {
    const scenario = scenarioOf(request);
    const rec = cards.get(String(params.jobCardId));
    if (!rec) return err(404, 'NOT_FOUND');
    if (rec.card.analyze_status !== 'ready')
      return err(409, 'STATE_CONFLICT', { reason: 'not_ready' });
    return startAnalysis(rec, scenario);
  }),
  http.post(p('/job-cards/:jobCardId/retry'), ({ params, request }) => {
    const scenario = scenarioOf(request);
    return retryStep(cards.get(String(params.jobCardId)), scenario);
  }),
  // 与 POST /cancel 一样：进行中只回当前卡，不在这里改成失败。没有可取消的任务是 409。
  http.post(p('/job-cards/:jobCardId/cancel'), ({ params }) => {
    const rec = cards.get(String(params.jobCardId));
    if (!rec) return err(404, 'NOT_FOUND');
    const c = rec.card;
    const steps = c.step_status;
    const open =
      c.phase === 'running' ||
      c.analyze_status === 'generating' ||
      c.questions_status === 'generating' ||
      (!!steps && Object.values(steps).some((status) => status === 'running'));
    if (!open) return err(409, 'STATE_CONFLICT', { reason: 'cancelled' });
    return HttpResponse.json(publish(rec), { status: 202 });
  }),
  http.post(p('/job-cards/:jobCardId/questions'), ({ params, request }) => {
    noteBrowserFeatures(request);
    // 开关关闭一律 403。scenario=ok 也不放行。状态与 respond.ts FEATURE_DISABLED 一致。
    if (!st.questions) return err(403, 'FEATURE_DISABLED');
    // 只在浏览器 e2e 带头时落题。单测打开开关后仍只回 generating，不改已有题目。
    if (browserFeature(request, 'questions')) {
      const rec = cards.get(String(params.jobCardId));
      if (!rec) return err(404, 'NOT_FOUND');
      fillQuestions(rec);
      rec.card.questions_status = 'ready';
      rec.card.updated_at = iso();
      return HttpResponse.json(publish(rec), { status: 202 });
    }
    return HttpResponse.json({ questions_status: 'generating' }, { status: 202 });
  }),
  http.patch(p('/job-cards/:jobCardId/questions/:questionId'), async ({ params, request }) => {
    const rec = cards.get(String(params.jobCardId));
    if (!rec) return err(404, 'NOT_FOUND');
    const body = await readJson(request);
    const status = body.status;
    if (status !== 'unpracticed' && status !== 'viewed' && status !== 'mastered') {
      return err(400, 'VALIDATION_ERROR', { field: 'status' });
    }
    const questions = rec.card.questions;
    if (!Array.isArray(questions)) return err(404, 'NOT_FOUND');
    const questionId = String(params.questionId);
    let found = false;
    rec.card.questions = questions.map((item) => {
      if (item.id !== questionId) return item;
      found = true;
      return { ...item, status };
    });
    if (!found) return err(404, 'NOT_FOUND');
    rec.card.updated_at = iso();
    return new HttpResponse(null, { status: 204 });
  }),
  http.patch(p('/job-cards/:jobCardId/checklist'), async ({ params, request }) => {
    const rec = cards.get(String(params.jobCardId));
    if (!rec) return err(404, 'NOT_FOUND');
    const b = await readJson(request);
    const items = checklistOf(b.items, rec.card.plan?.checklist ?? []);
    if (!Array.isArray(items)) return items;
    rec.card.plan = { ...rec.card.plan, checklist: items };
    rec.card.updated_at = iso();
    return HttpResponse.json(publish(rec));
  }),
  http.get(p('/files'), ({ request }) => {
    const purpose = new URL(request.url).searchParams.get('purpose');
    if (purpose !== 'resume') {
      return err(400, 'VALIDATION_ERROR', { field: 'purpose', reason: 'enum' });
    }
    // 未删除且脱敏成功。入库顺序的反序即 created_at 倒序。不看上传开关，也不带正文。
    const rows = [...files.values()].filter(
      (f) => f.purpose === 'resume' && f.resume_deleted_at == null && f.redact_status === 'ok',
    );
    const items = rows
      .map((f, index) => ({
        id: f.id,
        filename: f.filename,
        created_at: new Date(Date.parse('2026-10-23T09:00:00.000Z') + index * 1000).toISOString(),
      }))
      .reverse();
    return HttpResponse.json({ items });
  }),
  http.post(p('/files'), ({ request }) => upload(request)),
  http.delete(p('/files/:fileId'), ({ params }) => {
    const f = files.get(String(params.fileId));
    if (!f) return err(404, 'NOT_FOUND');
    if (!f.file_deleted_at) {
      f.file_deleted_at = iso();
      f.resume_deleted_at = f.purpose === 'resume' ? f.file_deleted_at : f.resume_deleted_at;
      f.resume_text_redacted = null;
      f.extracted_text = null;
      for (const rec of cards.values()) {
        if (rec.card.resume_file_id === f.id) rec.card.resume_file_id = null;
      }
    }
    return new HttpResponse(null, { status: 204 });
  }),
];
