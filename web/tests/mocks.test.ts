import { describe, expect, it } from 'vitest';
import { request } from '@/lib/api/client';
import { ApiError, resolveError } from '@/lib/errors';
import { isJobCardInFlight, type JobCard } from '@/lib/api/hooks';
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
  it('成功：服务端自动推进 1→2→3 到 ready', async () => {
    const c = await create();
    await request('post', '/job-cards/{jobCardId}/breakdown', { params: { jobCardId: c.id! } });
    const done = await poll(c.id!);
    expect(done.analyze_status).toBe('ready');
    expect(done.step_status).toEqual({ breakdown: 'ok', match: 'ok', plan: 'ok' });
  });
  it('步骤 2 失败 → partial，plan=skipped；重试后 ready（刷新=继续轮询同一 id）', async () => {
    const c = await create();
    await fetch(`http://localhost/api/v1/job-cards/${c.id}/breakdown`, {
      method: 'POST',
      headers: { 'x-mock-scenario': 'step2_fail' },
    });
    const p = await poll(c.id!);
    expect(p.analyze_status).toBe('partial');
    expect(p.step_status).toEqual({ breakdown: 'ok', match: 'failed', plan: 'skipped' });
    await request('post', '/job-cards/{jobCardId}/retry', { params: { jobCardId: c.id! } });
    expect((await poll(c.id!)).analyze_status).toBe('ready');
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
