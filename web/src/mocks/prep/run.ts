/**
 * 岗位解析状态机：预留、三步推进、失败重试。
 * 脱敏进行中返回 409 STATE_CONFLICT，details.reason=redacting。
 */
import { HttpResponse } from 'msw';
import { prepProgress } from '@/lib/prep/progress';
import { err } from '../utils';
import { fillBreakdown, fillMatch, fillPlan } from './content';
import {
  ORDER,
  cards,
  endOfShanghaiDay,
  failOf,
  iso,
  noteJobprepSettle,
  openReservation,
  publish,
  pushEvent,
  quotaDetails,
  release,
  shanghaiDate,
  st,
  takeRate,
  type Rec,
} from './state';

export function advance(rec: Rec) {
  const c = rec.card;
  if (c.analyze_status !== 'generating' || !c.step_status) return;
  const ss = c.step_status;
  const i = ORDER.findIndex((k) => ss[k] === 'running' || ss[k] === 'pending');
  if (i < 0) return;
  const k = ORDER[i];
  if (ss[k] === 'pending') {
    ss[k] = 'running';
    c.phase = 'running';
    c.updated_at = iso();
    return;
  }
  if (rec.failStep === k) {
    ss[k] = 'failed';
    if (!st.stickyFail) rec.failStep = null;
    c.last_error = 'AI_UPSTREAM_ERROR';
    pushEvent('jd_analyze_step_fail', { step: k, fail_reason: 'mock', job_card_id: c.id ?? '' });
    if (k === 'breakdown') {
      ss.match = 'skipped';
      ss.plan = 'skipped';
      c.analyze_status = 'failed';
      c.phase = 'failed';
      release(rec, 'step1_failed');
      pushEvent('jd_analyze_fail', { job_card_id: c.id ?? '', fail_reason: 'step1' });
    } else {
      if (k === 'match') ss.plan = 'skipped';
      c.analyze_status = 'partial';
      c.phase = 'awaiting_retry';
      if (rec.reservation?.status === 'reserved') {
        rec.reservation.phase = 'awaiting_retry';
        rec.reservation.expiresAt = endOfShanghaiDay(rec.reservation.acceptedAt);
      }
      pushEvent('jd_analyze_fail', { job_card_id: c.id ?? '', fail_reason: 'partial' });
    }
    c.progress = 0;
    c.updated_at = iso();
    return;
  }
  ss[k] = 'ok';
  if (k === 'breakdown') fillBreakdown(rec);
  if (k === 'match') {
    fillMatch(rec);
    if (rec.reservation?.status === 'reserved') {
      if (rec.reservation.charged) {
        noteJobprepSettle();
        st.reserved = Math.max(0, st.reserved - 1);
      }
      rec.reservation.status = 'settled';
    }
    pushEvent('skill_match_done', {
      job_card_id: c.id ?? '',
      score_bucket: c.match_score == null ? 'none' : c.match_score >= 80 ? '80+' : 'lt80',
      basis: c.match_basis ?? 'none',
      gap_count: c.match?.skills?.filter((s) => s.level === 'gap').length ?? 0,
      evidence_count: c.match?.skills?.reduce((n, s) => n + (s.evidence?.length ?? 0), 0) ?? 0,
    });
  }
  if (k === 'plan') {
    fillPlan(rec);
    c.analyze_status = 'ready';
    c.phase = 'done';
    c.last_error = null;
    c.stale = false;
    pushEvent('jd_analyze_done', {
      job_card_id: c.id ?? '',
      duration_ms: 1000,
      skill_count: c.breakdown?.skills?.length ?? 0,
    });
  }
  c.progress = prepProgress(c, rec.config.questions);
  c.updated_at = iso();
}

export function beginRun(rec: Rec, from: number, scenario: string) {
  const c = rec.card;
  rec.failStep = st.stickyFail ?? failOf(scenario);
  rec.lowConf = scenario === 'low_conf' || st.forceLowConf;
  rec.config = { p1b: st.p1b, p1d: st.p1d, questions: st.questions };
  c.analyze_status = 'generating';
  c.phase = 'running';
  c.step_status ??= { breakdown: 'pending', match: 'pending', plan: 'pending' };
  ORDER.forEach((k, i) => {
    if (i >= from) c.step_status![k] = 'pending';
  });
  if (
    c.notice === 'updated' ||
    c.notice === 'updated_free' ||
    c.notice === 'retry_expired' ||
    c.notice === 'retry_limit_card' ||
    c.notice === 'retry_limit_user' ||
    c.notice === 'too_fast'
  ) {
    c.notice = null;
  }
  c.progress = 0;
  c.updated_at = iso();
}

export function gate(scenario: string) {
  if (scenario === 'circuit_open') return err(503, 'AI_CIRCUIT_OPEN');
  if (scenario === 'too_fast')
    return err(429, 'RATE_LIMITED', { scope: 'jobprep' }, { 'Retry-After': '60' });
  if (scenario === 'task_in_progress') return err(409, 'TASK_IN_PROGRESS', { phase: 'running' });
  if (scenario === 'quota_exhausted') return err(429, 'QUOTA_EXCEEDED', quotaDetails());
  if (scenario === 'redacting') return err(409, 'STATE_CONFLICT', { reason: 'redacting' });
  return null;
}

export function redactingConflict() {
  return err(409, 'STATE_CONFLICT', { reason: 'redacting' });
}

function dropFailedResume(rec: Rec) {
  rec.card.notice = 'redact_failed';
  rec.card.has_resume = false;
  rec.card.resume_file_id = null;
  rec.card.redact_status = 'failed';
  rec.card.redact_fail_reason = 'strong_rule_hit';
  rec.hadRedact = true;
  rec.snapshot = null;
}

export function startAnalysis(rec: Rec, scenario: string) {
  const blocked = gate(scenario);
  if (blocked) return blocked;
  if (scenario === 'redact_failed') dropFailedResume(rec);
  if (rec.card.notice === 'pending') return redactingConflict();
  if (rec.card.phase === 'running') return err(409, 'TASK_IN_PROGRESS', { phase: 'running' });
  if (!takeRate()) return err(429, 'RATE_LIMITED', { scope: 'jobprep' }, { 'Retry-After': '60' });
  const regenerating =
    rec.card.phase === 'awaiting_retry' && rec.reservation?.status === 'reserved';
  const free = !rec.card.j14_free_regen_used && rec.card.notice === 'updated_free';
  if (free) {
    if (regenerating) release(rec, 'user_regenerate');
    rec.card.j14_free_regen_used = true;
    pushEvent('j14_free_regen_used', { job_card_id: rec.card.id ?? '' });
    beginRun(rec, 0, scenario);
    return HttpResponse.json(publish(rec), { status: 202 });
  }
  if (regenerating) {
    if (st.used + st.reserved - 1 >= st.limit) return err(429, 'QUOTA_EXCEEDED', quotaDetails());
    release(rec, 'user_regenerate');
    openReservation(rec);
    beginRun(rec, 0, scenario);
    return HttpResponse.json(publish(rec), { status: 202 });
  }
  if (st.used + st.reserved >= st.limit) return err(429, 'QUOTA_EXCEEDED', quotaDetails());
  openReservation(rec);
  beginRun(rec, 0, scenario);
  return HttpResponse.json(publish(rec), { status: 202 });
}

export function rollRetryDay() {
  const day = shanghaiDate(st.clock());
  if (st.retryDay === day) return;
  const first = st.retryDay === '';
  st.retryDay = day;
  if (first) return;
  st.userRetries = 0;
  for (const rec of cards.values()) rec.retryCount = 0;
}

export function retryStep(rec: Rec | undefined, scenario: string) {
  if (scenario === 'circuit_open') return err(503, 'AI_CIRCUIT_OPEN');
  if (scenario === 'too_fast')
    return err(429, 'RATE_LIMITED', { scope: 'jobprep' }, { 'Retry-After': '60' });
  if (scenario === 'retry_limit_user') return err(429, 'RETRY_LIMIT', { scope: 'user' });
  if (scenario === 'retry_limit_card') return err(429, 'RETRY_LIMIT', { scope: 'card' });
  if (scenario === 'retry_expired') {
    if (rec) {
      release(rec, 'expired');
      rec.card.phase = 'failed';
      rec.card.notice = 'retry_expired';
    }
    return err(409, 'RETRY_EXPIRED');
  }
  if (!rec || rec.card.phase !== 'awaiting_retry') return err(409, 'STATE_CONFLICT');
  rollRetryDay();
  const reserved = rec.reservation;
  if (reserved?.status === 'reserved' && st.clock() >= endOfShanghaiDay(reserved.acceptedAt)) {
    release(rec, 'expired');
    rec.card.phase = 'failed';
    rec.card.notice = 'retry_expired';
    return err(409, 'RETRY_EXPIRED');
  }
  if (rec.retryCount >= st.cardRetryMax) {
    rec.card.notice = 'retry_limit_card';
    pushEvent('prep_retry_limit', { job_card_id: rec.card.id ?? '', scope: 'card' });
    return err(429, 'RETRY_LIMIT', { scope: 'card' });
  }
  if (st.userRetries >= st.userRetryMax) {
    rec.card.notice = 'retry_limit_user';
    pushEvent('prep_retry_limit', { job_card_id: rec.card.id ?? '', scope: 'user' });
    return err(429, 'RETRY_LIMIT', { scope: 'user' });
  }
  if (!takeRate()) {
    rec.card.notice = 'too_fast';
    return err(429, 'RATE_LIMITED', { scope: 'jobprep' }, { 'Retry-After': '60' });
  }
  rec.retryCount += 1;
  st.userRetries += 1;
  if (reserved?.status === 'reserved') {
    reserved.phase = 'running';
    reserved.leaseToken = crypto.randomUUID();
    reserved.expiresAt = Math.min(
      st.clock() + 15 * 60 * 1000,
      endOfShanghaiDay(reserved.acceptedAt),
    );
  }
  const from = rec.card.step_status?.match === 'failed' ? 1 : 2;
  pushEvent('jd_analyze_step_retry', {
    step: from === 1 ? 'match' : 'plan',
    job_card_id: rec.card.id ?? '',
  });
  beginRun(rec, from, scenario);
  return HttpResponse.json(publish(rec), { status: 202 });
}
