import { beforeEach, describe, expect, it } from 'vitest';
import * as configRoute from '@/app/api/v1/config/public/route';
import * as quotaRoute from '@/app/api/v1/quota/route';
import * as eventsRoute from '@/app/api/v1/events/route';
import * as meRoute from '@/app/api/v1/me/route';
import { EVENT_WHITELIST, filterEventProps } from '@/server/kb/events/whitelist';
import { trackServerEvent } from '@/server/kb/services/events';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { NOW, RATE, U1, U2, call, setup } from './l3-helpers';

let repo: MemoryRepo;
beforeEach(() => {
  repo = setup();
  NOW.value = new Date('2026-10-28T04:00:00Z');
});

describe('BE-11 GET /config/public', () => {
  it('匿名可读，不返回 401；只含 public_config + feature_questions_enabled', async () => {
    repo.featureQuestionsEnabled = true;
    const r = await call(configRoute.GET, 'GET', { user: null });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      wechat_login_enabled: false,
      terms_version: '2026-10-v1',
      resume_upload_enabled: true,
      feature_questions_enabled: true,
    });
  });
  it('无效 token 也不返回 401（接口不鉴权）', async () => {
    const r = await call(configRoute.GET, 'GET', { user: 'bad' });
    expect(r.status).toBe(200);
  });
  it('不透出其他 system_config 项', async () => {
    const r = await call(configRoute.GET, 'GET', { user: null });
    expect(Object.keys(r.body!)).not.toContain('daily_budget_usd');
    expect(r.body!.feature_questions_enabled).toBe(false);
  });
});

describe('BE-11 GET /quota', () => {
  it('未登录 401', async () => {
    expect((await call(quotaRoute.GET, 'GET', { user: null })).status).toBe(401);
  });
  it('remaining = limit − (used + reserved)，按上海日期；不返回 export_daily', async () => {
    repo.usage.set(`${U1}:2026-10-28`, [{ key: 'jobprep_daily', used: 6, reserved: 2 }]);
    repo.warns.set(`${U1}:2026-10-28`, ['jobprep_daily']);
    const r = await call(quotaRoute.GET, 'GET');
    expect(r.status).toBe(200);
    expect(r.body!.date).toBe('2026-10-28');
    expect(r.body!.reset_at).toBe('2026-10-28T16:00:00.000Z');
    const keys = r.body!.items.map((i: { key: string }) => i.key);
    expect(keys).not.toContain('export_daily');
    const jp = r.body!.items.find((i: { key: string }) => i.key === 'jobprep_daily');
    expect(jp).toEqual({
      key: 'jobprep_daily',
      used: 6,
      reserved: 2,
      limit: 10,
      remaining: 2,
      warn80: true,
    });
    const qa = r.body!.items.find((i: { key: string }) => i.key === 'qa_daily');
    expect(qa).not.toHaveProperty('warn80');
  });
  it('上海 0 点重置：UTC 16:00 后算次日', async () => {
    NOW.value = new Date('2026-10-28T16:30:00Z');
    expect((await call(quotaRoute.GET, 'GET')).body!.date).toBe('2026-10-29');
  });
  it('用户覆盖限额优先；remaining 不为负', async () => {
    repo.quotaOverrides.set(U1, { questions_daily: 1 });
    repo.usage.set(`${U1}:2026-10-28`, [{ key: 'questions_daily', used: 1, reserved: 1 }]);
    const q = (await call(quotaRoute.GET, 'GET')).body!.items.find(
      (i: { key: string }) => i.key === 'questions_daily',
    );
    expect(q.limit).toBe(1);
    expect(q.remaining).toBe(0);
  });
  it('账号禁用 403 ACCOUNT_DISABLED', async () => {
    repo.profiles.get(U1)!.status = 'disabled';
    const r = await call(quotaRoute.GET, 'GET');
    expect([r.status, r.body!.error.code]).toEqual([403, 'ACCOUNT_DISABLED']);
  });
});

describe('BE-11 POST /events', () => {
  it('匿名上报 202，user_id 为空', async () => {
    const r = await call(eventsRoute.POST, 'POST', {
      user: null,
      body: {
        anon_id: 'a1',
        events: [
          { name: 'wechat_login_placeholder_click', props: { page: 'P01', is_new_visitor: true } },
        ],
      },
    });
    expect(r.status).toBe(202);
    expect(repo.events[0]).toMatchObject({
      user_id: null,
      anon_id: 'a1',
      props: { page: 'P01', is_new_visitor: true },
    });
  });
  it('登录上报带 user_id', async () => {
    await call(eventsRoute.POST, 'POST', {
      user: U2,
      body: { events: [{ name: 'page_view', props: { page: 'P04' } }] },
    });
    expect(repo.events[0].user_id).toBe(U2);
  });
  it('白名单外的 props 键与长文本被丢弃（JD/简历不进埋点）', async () => {
    await call(eventsRoute.POST, 'POST', {
      body: {
        events: [
          {
            name: 'question_expand',
            props: {
              category: 'sql',
              jd_text: '很长的JD',
              status: 'x'.repeat(65),
              nested: { a: 1 },
            },
          },
        ],
      },
    });
    expect(repo.events[0].props).toEqual({ category: 'sql' });
  });
  it('未知事件与仅服务端事件被静默丢弃', async () => {
    const r = await call(eventsRoute.POST, 'POST', {
      body: {
        events: [{ name: 'unknown_evt' }, { name: 'jobcard_create', props: { has_resume: true } }],
      },
    });
    expect(r.status).toBe(202);
    expect(repo.events).toHaveLength(0);
  });
  it('超过 50 条 400', async () => {
    const events = Array.from({ length: 51 }, () => ({ name: 'page_view' }));
    const r = await call(eventsRoute.POST, 'POST', { body: { events } });
    expect([r.status, r.body!.error.code]).toEqual([400, 'VALIDATION_ERROR']);
  });
  it('空数组、名字格式错误、props 超 4KB 均 400', async () => {
    expect((await call(eventsRoute.POST, 'POST', { body: { events: [] } })).status).toBe(400);
    expect(
      (await call(eventsRoute.POST, 'POST', { body: { events: [{ name: 'Bad-Name' }] } })).status,
    ).toBe(400);
    expect(
      (
        await call(eventsRoute.POST, 'POST', {
          body: { events: [{ name: 'page_view', props: { page: 'x'.repeat(5000) } }] },
        })
      ).status,
    ).toBe(400);
  });
  it('带了无效 token 401', async () => {
    expect(
      (
        await call(eventsRoute.POST, 'POST', {
          user: 'zz',
          body: { events: [{ name: 'page_view' }] },
        })
      ).status,
    ).toBe(401);
  });
  it('按 IP 限流：key 取 x-forwarded-for 首个 IP；超限 429 RATE_LIMITED + Retry-After，且不落库', async () => {
    await call(eventsRoute.POST, 'POST', {
      user: null,
      headers: { 'x-forwarded-for': '1.2.3.4, 10.0.0.1' },
      body: { events: [{ name: 'page_view' }] },
    });
    expect(RATE.calls[0]).toEqual({ key: 'events:ip:1.2.3.4', limit: 120, windowSec: 60 });
    RATE.next = { ok: false, retryAfterSec: 17 };
    const r = await call(eventsRoute.POST, 'POST', {
      user: null,
      body: { events: [{ name: 'page_view' }] },
    });
    expect([r.status, r.body!.error.code, r.headers.get('retry-after')]).toEqual([
      429,
      'RATE_LIMITED',
      '17',
    ]);
    expect(RATE.calls[1].key).toBe('events:ip:unknown');
    expect(repo.events).toHaveLength(1);
  });
  it('服务端埋点同样按白名单过滤', async () => {
    await trackServerEvent(repo, U1, 'prep_retry_limit', {
      job_card_id: 'c1',
      scope: 'card',
      resume_text: '张三',
    });
    await trackServerEvent(repo, U1, 'not_listed', {});
    expect(repo.events).toEqual([
      expect.objectContaining({
        name: 'prep_retry_limit',
        props: { job_card_id: 'c1', scope: 'card' },
      }),
    ]);
  });
  it('白名单覆盖附录 D 每个事件，事件名都合法', () => {
    for (const name of Object.keys(EVENT_WHITELIST)) {
      expect(name).toMatch(/^[a-z][a-z0-9_]{1,63}$/);
      const spec = EVENT_WHITELIST[name];
      const sample = Object.fromEntries(spec.props.map((k) => [k, 1]));
      expect(filterEventProps(name, { ...sample, body_text: 'x' }, 'server')).toEqual(sample);
    }
    expect(Object.keys(EVENT_WHITELIST)).toHaveLength(39);
  });
});

describe('BE-11 /me（F15 设置）', () => {
  it('GET 返回资料，不含 status 等内部字段', async () => {
    const r = await call(meRoute.GET, 'GET');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: U1, email: 'a@example.com', onboarded: true });
    expect(r.body).not.toHaveProperty('status');
  });
  it('PATCH 昵称去首尾空格；超 20 字 400', async () => {
    expect(
      (await call(meRoute.PATCH, 'PATCH', { body: { nickname: '  老己  ' } })).body!.nickname,
    ).toBe('老己');
    expect(
      (await call(meRoute.PATCH, 'PATCH', { body: { nickname: '字'.repeat(21) } })).status,
    ).toBe(400);
    expect((await call(meRoute.PATCH, 'PATCH', { body: { nickname: '   ' } })).status).toBe(400);
  });
  it('PATCH 头像需为本人文件', async () => {
    const f = '33333333-3333-4333-8333-333333333333';
    expect((await call(meRoute.PATCH, 'PATCH', { body: { avatar_file_id: f } })).status).toBe(400);
    repo.avatars.set(`${U1}:${f}`, 'https://cdn.example/a.png');
    expect(
      (await call(meRoute.PATCH, 'PATCH', { body: { avatar_file_id: f } })).body!.avatar_url,
    ).toBe('https://cdn.example/a.png');
  });
  it('PATCH 空对象 / 非 JSON 400；未登录 401', async () => {
    expect((await call(meRoute.PATCH, 'PATCH', { body: {} })).status).toBe(400);
    expect(
      (await call(meRoute.PATCH, 'PATCH', { user: null, body: { nickname: 'a' } })).status,
    ).toBe(401);
  });
});
