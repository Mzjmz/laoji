import { describe, expect, it, vi } from 'vitest';

vi.mock('@/server/profile/avatar', () => ({
  bindAvatar: vi.fn(async () => undefined),
  signAvatarUrl: vi.fn(async () => null),
}));

import * as cfgR from '@/app/api/v1/config/public/route';
import * as evR from '@/app/api/v1/events/route';
import * as onbR from '@/app/api/v1/me/onboarding/route';
import * as meR from '@/app/api/v1/me/route';
import * as quotaR from '@/app/api/v1/quota/route';
import { UID } from './helpers';
import { call, installMemDeps } from './route-helpers';

const st = installMemDeps();
const IP = { 'x-forwarded-for': '9.9.9.9' };
const events = { events: [{ name: 'page_view', props: { page: '/kb' } }] };

describe('config/public', () => {
  it('匿名可读，不返回 401', async () => {
    st.repo.featureQuestionsEnabled = true;
    const r = await call(cfgR.GET, 'GET', { token: null });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ feature_questions_enabled: true, terms_version: '2026-10-v1' });
  });
});

describe('me / onboarding / quota', () => {
  it('GET/PATCH /me', async () => {
    expect((await call(meR.GET, 'GET')).body).toMatchObject({ id: UID, onboarded: false });
    const p = await call(meR.PATCH, 'PATCH', { body: { nickname: ' 阿玛 ' } });
    expect(p.body).toMatchObject({ nickname: '阿玛' });
    expect((await call(meR.PATCH, 'PATCH', { body: {} })).status).toBe(400);
  });
  it('POST /me/onboarding 200 返回空间列表；重复 409', async () => {
    const r = await call(onbR.POST, 'POST', { body: { roles: ['bigdata'] } });
    expect(r.status).toBe(200);
    expect(r.body).toHaveLength(2);
    const again = await call(onbR.POST, 'POST', { body: { roles: [] } });
    expect(again).toMatchObject({
      status: 409,
      body: { details: { reason: 'already_onboarded' } },
    });
  });
  it('GET /quota 含 export_daily（limit/used/remaining）；未登录 401', async () => {
    const r = await call(quotaR.GET, 'GET');
    const items = r.body?.items as {
      key: string;
      used: number;
      reserved: number;
      limit: number;
      remaining: number;
      warn80?: boolean;
    }[];
    const keys = items.map((i) => i.key);
    expect(keys).toContain('export_daily');
    expect(keys).toHaveLength(6);
    expect(items.find((i) => i.key === 'export_daily')).toEqual({
      key: 'export_daily',
      used: 0,
      reserved: 0,
      limit: 5,
      remaining: 5,
      warn80: false,
    });
    expect(items.map((i) => [i.key, i.warn80])).toEqual([
      ['qa_daily', false],
      ['organize_daily', false],
      ['jobprep_daily', false],
      ['questions_daily', false],
      ['ppt_daily', false],
      ['export_daily', false],
    ]);
    expect((await call(quotaR.GET, 'GET', { token: null })).status).toBe(401);
  });
});

describe('POST /events', () => {
  it('匿名 202，只按 IP 限流', async () => {
    const r = await call(evR.POST, 'POST', { token: null, headers: IP, body: events });
    expect(r.status).toBe(202);
    expect(st.keys).toEqual(['events:ip:9.9.9.9']);
    expect(st.repo.events).toHaveLength(1);
  });
  it('登录时 IP 与用户两道限流都要过', async () => {
    await call(evR.POST, 'POST', { headers: IP, body: events });
    expect(st.keys).toEqual(['events:ip:9.9.9.9', `events:user:${UID}`]);
    expect(st.repo.events[0].user_id).toBe(UID);
  });
  it('IP 超限 → 429 RATE_LIMITED + Retry-After；用户超限同样 429', async () => {
    st.limited.add('events:ip:9.9.9.9');
    const r = await call(evR.POST, 'POST', { headers: IP, body: events });
    expect(r).toMatchObject({ status: 429, body: { code: 'RATE_LIMITED' } });
    expect(r.headers.get('retry-after')).toBe('7');
    st.limited.clear();
    st.limited.add(`events:user:${UID}`);
    expect((await call(evR.POST, 'POST', { headers: IP, body: events })).status).toBe(429);
    expect(st.repo.events).toHaveLength(0);
  });
  it('ctx：page/app_version/session_id 并入事件；事件自带 page 优先', async () => {
    const ctx = { page: '/home', app_version: '1.2.0', session_id: 's1' };
    const body = { ctx, events: [{ name: 'search', props: { mode: 'kw' } }, ...events.events] };
    expect((await call(evR.POST, 'POST', { headers: IP, body })).status).toBe(202);
    expect(st.repo.events.map((e) => [e.page, e.props])).toEqual([
      ['/home', { mode: 'kw', session_id: 's1', app_version: '1.2.0' }],
      ['/home', { page: '/kb', session_id: 's1', app_version: '1.2.0' }],
    ]);
  });
  it('ctx：未知字段 / 缺字段 / 类型不对 / 非对象 → 400 VALIDATION_ERROR', async () => {
    const ok = { page: '/', app_version: '1', session_id: 's' };
    const bad = async (ctx: unknown) =>
      (await call(evR.POST, 'POST', { headers: IP, body: { ctx, ...events } })).body;
    expect(await bad({ ...ok, extra: 1 })).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { field: 'ctx.extra', reason: 'unknown_field' },
    });
    expect(await bad({ page: '/', app_version: '1' })).toMatchObject({
      details: { field: 'ctx.session_id', reason: 'must_be_string' },
    });
    expect(await bad({ ...ok, page: 1 })).toMatchObject({ details: { field: 'ctx.page' } });
    expect(await bad('x')).toMatchObject({ details: { field: 'ctx', reason: 'must_be_object' } });
    expect(st.repo.events).toHaveLength(0);
  });
  it('token 无效 401；格式错误 400', async () => {
    expect((await call(evR.POST, 'POST', { token: 'bad', body: events })).status).toBe(401);
    expect((await call(evR.POST, 'POST', { body: { events: [] } })).status).toBe(400);
  });
});
