import { describe, expect, it } from 'vitest';
import { EVENT_WHITELIST, filterEventProps } from '@/server/kb/events/whitelist';
import {
  EVENTS_RATE_IP,
  EVENTS_RATE_USER,
  clientIp,
  trackEvents,
  trackServerEvent,
} from '@/server/kb/services/events';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { UID, err } from './helpers';

describe('whitelist', () => {
  it('只留白名单键与公共属性；长字符串、对象丢弃；未知事件 null', () => {
    expect(
      filterEventProps(
        'search',
        {
          mode: 'kw',
          result_count: 3,
          session_id: 's',
          q: '原文',
          big: { a: 1 },
          latency_ms: 'x'.repeat(65),
        },
        'client',
      ),
    ).toEqual({ mode: 'kw', result_count: 3, session_id: 's' });
    expect(filterEventProps('nope', {}, 'client')).toBeNull();
  });
  it('仅服务端事件不接受客户端上报；both 两端都可', () => {
    expect(filterEventProps('entry_create', {}, 'client')).toBeNull();
    expect(filterEventProps('entry_create', {}, 'server')).toEqual({});
    expect(filterEventProps('ppt_generate', {}, 'client')).toEqual({});
    expect(EVENT_WHITELIST.late_result_discarded.source).toBe('server');
  });
  it('quota_blocked_click 只留 key，正文丢掉', () => {
    expect(EVENT_WHITELIST.quota_blocked_click).toEqual({ source: 'client', props: ['key'] });
    expect(
      filterEventProps(
        'quota_blocked_click',
        { key: 'jobprep', text: '岗位正文', content: '笔记' },
        'client',
      ),
    ).toEqual({ key: 'jobprep' });
  });
  it('achievement_placeholder_click 只留 position', () => {
    expect(EVENT_WHITELIST.achievement_placeholder_click).toEqual({
      source: 'client',
      props: ['position'],
    });
    expect(
      filterEventProps(
        'achievement_placeholder_click',
        { position: '知识园丁', label: '知识园丁', text: '即将开放' },
        'client',
      ),
    ).toEqual({ position: '知识园丁' });
    expect(
      filterEventProps('achievement_placeholder_click', { position: '成就墙' }, 'client'),
    ).toEqual({ position: '成就墙' });
  });
  it('短标量数组保留（roles）', () => {
    expect(filterEventProps('onboarding_complete', { roles: ['dw', 'bigdata'] }, 'client')).toEqual(
      {
        roles: ['dw', 'bigdata'],
      },
    );
  });
});

describe('trackEvents', () => {
  it('写入白名单内事件，丢弃未知/仅服务端事件，返回写入条数', async () => {
    const repo = new MemoryRepo();
    const n = await trackEvents(repo, UID, {
      anon_id: 'a1',
      events: [
        { name: 'page_view', props: { page: '/kb' }, client_ts: '2026-10-28T01:00:00+08:00' },
        { name: 'entry_create' },
        { name: 'unknown_evt' },
      ],
    });
    expect(n).toBe(1);
    expect(repo.events).toEqual([
      {
        user_id: UID,
        anon_id: 'a1',
        name: 'page_view',
        props: { page: '/kb' },
        page: null,
        client_ts: '2026-10-27T17:00:00.000Z',
      },
    ]);
  });
  it('格式校验：0 条 / 超 50 条 / 名称非法 / props 超 4KB / client_ts 非法 → 400', async () => {
    const repo = new MemoryRepo();
    const bad = async (body: unknown) => (await err(trackEvents(repo, null, body))).details;
    expect(await bad({ events: [] })).toEqual({ field: 'events', reason: 'min_items_1' });
    expect(await bad({ events: Array(51).fill({ name: 'page_view' }) })).toMatchObject({
      reason: 'max_items_50',
    });
    expect(await bad({ events: [{ name: 'Bad-Name' }] })).toMatchObject({ reason: 'pattern' });
    expect(
      await bad({ events: [{ name: 'page_view', props: { page: 'x'.repeat(5000) } }] }),
    ).toMatchObject({
      reason: 'max_bytes_4096',
    });
    expect(await bad({ events: [{ name: 'page_view', client_ts: 'nope' }] })).toMatchObject({
      reason: 'date_time',
    });
  });
  it('login_code_send、qa_ask、chat_send 丢掉邮箱和正文', () => {
    const email = 'probe.user@fictional.test';
    const body = '提问正文不要留下';
    expect(
      filterEventProps(
        'login_code_send',
        { result: 'whitelist', email, email_domain: 'fictional.test', content: body },
        'server',
      ),
    ).toEqual({ result: 'whitelist', email_domain: 'fictional.test' });
    expect(
      filterEventProps(
        'qa_ask',
        {
          scope: 'all',
          citation_count: 0,
          no_kb_hit: true,
          status: 'ok',
          email,
          content: body,
          question: body,
        },
        'server',
      ),
    ).toEqual({ scope: 'all', citation_count: 0, no_kb_hit: true, status: 'ok' });
    expect(
      filterEventProps('chat_send', { use_kb: false, email, content: body }, 'server'),
    ).toEqual({ use_kb: false });
  });
  it('trackServerEvent 走同一白名单', async () => {
    const repo = new MemoryRepo();
    await trackServerEvent(repo, UID, 'entry_create', {
      source_type: 'manual',
      content_md: '正文',
    });
    await trackServerEvent(repo, UID, 'unknown_evt', {});
    expect(repo.events.map((e) => e.props)).toEqual([{ source_type: 'manual' }]);
  });
});

describe('rate & ip', () => {
  it('限流口径：IP 120/分钟，用户 60/分钟', () => {
    expect(EVENTS_RATE_IP).toEqual({ limit: 120, windowSec: 60 });
    expect(EVENTS_RATE_USER).toEqual({ limit: 60, windowSec: 60 });
  });
  it('clientIp：x-forwarded-for 第一个 → x-real-ip → unknown', () => {
    const r = (h: Record<string, string>) => clientIp(new Request('http://x/', { headers: h }));
    expect(r({ 'x-forwarded-for': ' 1.1.1.1 , 2.2.2.2' })).toBe('1.1.1.1');
    expect(r({ 'x-real-ip': '3.3.3.3' })).toBe('3.3.3.3');
    expect(r({})).toBe('unknown');
  });
});
