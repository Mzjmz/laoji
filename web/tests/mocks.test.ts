import { describe, expect, it } from 'vitest';
import { request } from '@/lib/api/client';
import { ApiError, resolveError } from '@/lib/errors';
import { canRetryJobCard, isJobCardInFlight, type JobCard } from '@/lib/api/hooks';
import { _eventPosts, injectEvents429 } from '@/mocks/handlers';
import { ROUTES } from '@/mocks/generated/routes';

const call = (m: string, p: string, scenario?: string) =>
  fetch('http://localhost/api/v1' + p.replace(/\{\w+\}/g, '00000000-0000-4000-8000-0000000000c1'), {
    method: m.toUpperCase(),
    headers: scenario ? { 'x-mock-scenario': scenario } : {},
    body: m === 'get' || m === 'delete' ? undefined : '{}',
  });

describe('MSW 覆盖全部一期接口', () => {
  it.each(ROUTES.map((r) => [r.operationId, r.method, r.path] as const))('%s', async (_, m, p) => {
    const res = await call(m, p);
    expect(res.status).toBeLessThan(500);
  });
});

async function errOf(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return e as ApiError;
  }
  throw new Error('expected error');
}

describe('岗位卡 step_status 轮询', () => {
  async function create(scenario?: string) {
    const r = await fetch('http://localhost/api/v1/job-cards', {
      method: 'POST',
      headers: scenario ? { 'x-mock-scenario': scenario } : {},
      body: '{}',
    });
    return (await r.json()) as JobCard;
  }
  const poll = async (id: string, max = 10) => {
    let c: JobCard | undefined;
    for (let i = 0; i < max; i++) {
      c = await request<JobCard>('get', '/job-cards/{jobCardId}', { params: { jobCardId: id } });
      if (!isJobCardInFlight(c)) break;
    }
    return c!;
  };
  it('成功：轮询推进 phase running → done', async () => {
    const c = await create();
    expect(c.phase).toBe('done');
    expect(canRetryJobCard(c)).toBe(false);
    const accepted = await request<JobCard>('post', '/job-cards/{jobCardId}/breakdown', {
      params: { jobCardId: c.id! },
    });
    expect(accepted.phase).toBe('running');
    expect(canRetryJobCard(accepted)).toBe(false);
    const phases: JobCard['phase'][] = [];
    let done: JobCard | undefined;
    for (let i = 0; i < 10; i++) {
      done = await request<JobCard>('get', '/job-cards/{jobCardId}', {
        params: { jobCardId: c.id! },
      });
      phases.push(done.phase);
      if (!isJobCardInFlight(done)) break;
    }
    expect(phases).toContain('running');
    expect(phases.at(-1)).toBe('done');
    expect(done!.analyze_status).toBe('ready');
    expect(done!.step_status).toEqual({ breakdown: 'ok', match: 'ok', plan: 'ok' });
    expect(canRetryJobCard(done)).toBe(false);
  });
  it('步骤 2 失败 → awaiting_retry；running 时拒绝重试；重试后 done', async () => {
    const c = await create();
    const accepted = await request<JobCard>('post', '/job-cards/{jobCardId}/breakdown', {
      params: { jobCardId: c.id! },
      headers: { 'x-mock-scenario': 'step2_fail' },
    });
    expect(accepted.phase).toBe('running');
    expect((await call('post', `/job-cards/${c.id}/retry`)).status).toBe(409);
    const p = await poll(c.id!);
    expect(p.analyze_status).toBe('partial');
    expect(p.phase).toBe('awaiting_retry');
    expect(p.step_status).toEqual({ breakdown: 'ok', match: 'failed', plan: 'skipped' });
    expect(canRetryJobCard(p)).toBe(true);
    const retried = await request<JobCard>('post', '/job-cards/{jobCardId}/retry', {
      params: { jobCardId: c.id! },
    });
    expect(retried.phase).toBe('running');
    const done = await poll(c.id!);
    expect(done.analyze_status).toBe('ready');
    expect(done.phase).toBe('done');
    expect(canRetryJobCard(done)).toBe(false);
  });
  it('步骤 1 失败 → phase=failed，不可重试；步骤 3 失败 → awaiting_retry', async () => {
    const c1 = await create();
    await request('post', '/job-cards/{jobCardId}/breakdown', {
      params: { jobCardId: c1.id! },
      headers: { 'x-mock-scenario': 'step1_fail' },
    });
    const failed = await poll(c1.id!);
    expect(failed.analyze_status).toBe('failed');
    expect(failed.phase).toBe('failed');
    expect(canRetryJobCard(failed)).toBe(false);
    expect((await call('post', `/job-cards/${c1.id}/retry`)).status).toBe(409);
    const c3 = await create();
    await request('post', '/job-cards/{jobCardId}/breakdown', {
      params: { jobCardId: c3.id! },
      headers: { 'x-mock-scenario': 'step3_fail' },
    });
    const partial = await poll(c3.id!);
    expect(partial.phase).toBe('awaiting_retry');
    expect(partial.step_status?.plan).toBe('failed');
    expect(canRetryJobCard(partial)).toBe(true);
  });
  it('POST /events 429 注入带 Retry-After，用完次数后恢复 202', async () => {
    injectEvents429(1, 4);
    const e = await errOf(
      request('post', '/events', { body: { events: [{ name: 'page_view' }] } }),
    );
    expect(e.status).toBe(429);
    expect(e.code).toBe('RATE_LIMITED');
    expect(e.retryAfter).toBe(4);
    await request('post', '/events', { body: { events: [{ name: 'page_view' }] } });
    expect(_eventPosts().map((p) => p.status)).toEqual([429, 202]);
  });
  it('AC-09-53 J25 确认后额度已满 429 quota.exhausted', async () => {
    const c = await create();
    const res = await fetch(
      `http://localhost/api/v1/job-cards/${c.id}/breakdown?mock=quota_exhausted`,
      { method: 'POST' },
    );
    expect(res.status).toBe(429);
    const r = resolveError(await res.json(), 'prep', { 功能: '岗位解析' });
    expect(r.key).toBe('quota.exhausted');
    expect(r.text).toBe('今天的岗位解析次数用完了，明天 0 点（北京时间）恢复');
  });
  it('AC-09-51 409 TASK_IN_PROGRESS', async () => {
    const res = await call('post', '/job-cards/{id}/breakdown', 'task_in_progress');
    expect(res.status).toBe(409);
    expect(resolveError(await res.json(), 'prep').key).toBe('prep.task_in_progress');
  });
  it('410 file_deleted / entry_closed 经 client 抛 ApiError', async () => {
    const e = await errOf(
      request('get', '/ppt/projects/{projectId}/download?mock=ppt_file_deleted', {
        params: { projectId: 'x' },
      }),
    );
    expect(e.status).toBe(410);
    expect(resolveError(e, 'ppt').key).toBe('ppt.file_deleted');
    const e2 = await errOf(
      request('get', '/ppt/projects/{projectId}/download?mock=ppt_entry_closed', {
        params: { projectId: 'x' },
      }),
    );
    expect(resolveError(e2, 'ppt').key).toBe('ppt.link_expired');
  });
  it('AC-09-52 RETRY_EXPIRED、RETRY_LIMIT scope、AC-09-48 RESUME_UPLOAD_DISABLED', async () => {
    expect(
      (await (await call('post', '/job-cards/{id}/retry', 'retry_limit_user')).json()).details
        .scope,
    ).toBe('user');
    expect((await call('post', '/job-cards/{id}/retry', 'retry_expired')).status).toBe(409);
    expect((await call('post', '/files', 'resume_upload_disabled')).status).toBe(403);
  });
});
