import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as convR from '@/app/api/v1/conversations/route';
import * as msgR from '@/app/api/v1/conversations/[conversationId]/messages/route';
import * as organizeR from '@/app/api/v1/organize/route';
import { PATCH } from '@/app/api/v1/ppt/projects/[projectId]/route';
import { POST as outline } from '@/app/api/v1/ppt/projects/[projectId]/outline/route';
import { POST as createPpt } from '@/app/api/v1/ppt/projects/route';
import { setDeps } from '@/server/kb/context';
import type { Llm } from '@/server/kb/llm';
import { ConfigProvider, StaticConfigSource } from '@/server/llm/config';
import { LLMGateway } from '@/server/llm/gateway';
import { InMemoryEventWriter, InMemoryLogWriter } from '@/server/llm/log';
import { MockProvider } from '@/server/llm/providers';
import type { ProviderRequest } from '@/server/llm/types';
import { PptDb, setPptDb } from '@/server/ppt/projects';
import { UID, clock } from '../kb/helpers';
import { TOKEN, call, installMemDeps } from '../kb/route-helpers';

/**
 * 三条路由的 ctx.llm 接到 LLMGateway，不重复 Q7-09 对 gateway.chat 的服务层用例。
 * 熔断默认关闭、daily_budget_usd=15、当日花费 16。
 * AC-16-5(a) / openapi：超预算仍 200，模型被调用，不出现 AI_CIRCUIT_OPEN，不写 llm_circuit_open。
 * 成功路径只写 llm_call_log。PRD 附录 G-2 的 cost_alert 默认关闭，这里不要求另写告警。
 * AC-16-5：circuit_enabled=true 且花费超过预算时三条路由 503，不调用模型，配额不扣。
 */
const DATE = '2026-10-28';
const BUDGET = 15;
const SPEND = 16;
const st = installMemDeps();

function reply(req: ProviderRequest): string {
  if (req.scene === 'organize') {
    return JSON.stringify({
      items: [{ title: '虚构条目', content_md: '虚构正文', key_points: ['要点'], tags: ['笔记'] }],
    });
  }
  if (req.scene === 'ppt_outline') {
    return JSON.stringify(
      [1, 2, 3].map((n) => ({ title: `第${n}页`, points: ['要点一', '要点二'] })),
    );
  }
  return '虚构回答';
}

interface Rig {
  provider: MockProvider;
  log: InMemoryLogWriter;
  events: InMemoryEventWriter;
  config: ConfigProvider;
}

let rig: Rig;

function mount(cutoffOn: boolean): Rig {
  const provider = new MockProvider({
    reply,
    usage: { tokens_in: 4, tokens_cached: 0, tokens_out: 4 },
  });
  const log = new InMemoryLogWriter();
  log.extraSpend = SPEND;
  const events = new InMemoryEventWriter();
  const config = new ConfigProvider(
    new StaticConfigSource(
      cutoffOn ? { circuit_enabled: true, daily_budget_usd: BUDGET } : { daily_budget_usd: BUDGET },
    ),
    0,
  );
  const gw = new LLMGateway({
    provider,
    config,
    log,
    events,
    env: {},
    sleep: async () => {},
  });
  const llm: Llm = {
    chat: (req) => gw.chat(req),
    async *stream(req) {
      for await (const chunk of gw.stream(req)) {
        if (chunk.type === 'delta') yield { type: 'delta', text: chunk.text };
        else yield { type: 'done', usage: chunk.usage, model: chunk.model };
      }
    },
  };
  setDeps({
    repo: st.repo,
    clock,
    embedder: st.embedder,
    llm,
    tokens: { verify: async (t) => (t === TOKEN ? UID : null) },
    rateLimit: async ({ key }) => {
      st.keys.push(key);
      return st.limited.has(key) ? { ok: false, retryAfterSec: 7 } : { ok: true, retryAfterSec: 0 };
    },
  });
  return { provider, log, events, config };
}

beforeEach(() => {
  setPptDb(new PptDb());
  rig = mount(false);
});
afterEach(() => setPptDb(null));

async function usage(key: string) {
  const row = (await st.repo.getQuotaUsage(UID, DATE)).find((r) => r.key === key);
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}

async function expectCutoffOff() {
  const cfg = await rig.config.get();
  expect(cfg.circuit_enabled).toBe(false);
  expect(cfg.daily_budget_usd).toBe(BUDGET);
  expect(await rig.log.todaySpendUsd()).toBeGreaterThan(BUDGET);
}

/** 模型被调用。预算超额只留下成功的 llm_call_log，不写熔断事件。 */
function expectCalled(scene: string) {
  expect(rig.provider.calls.some((c) => c.scene === scene)).toBe(true);
  expect(rig.events.rows.map((row) => row.name)).not.toContain('llm_circuit_open');
  const rows = rig.log.rows.filter((row) => row.scene === scene);
  expect(rows.length).toBeGreaterThan(0);
  expect(rows.every((row) => row.ok && row.error === null)).toBe(true);
}

async function conversation() {
  const res = await call(convR.POST, 'POST', { body: { type: 'qa' } });
  expect(res.status).toBe(201);
  return String(res.body?.id);
}

async function pptReady() {
  const conv = await st.repo.insertConversation({
    user_id: UID,
    type: 'reading',
    title: null,
    use_kb: false,
    space_scope: { mode: 'all' },
    book_title: '虚构书稿',
    book_author: null,
  });
  const created = await call(createPpt, 'POST', { body: { conversation_id: conv.id } });
  expect(created.status).toBe(201);
  const id = String(created.body?.id);
  const patched = await call(PATCH, 'PATCH', {
    params: { projectId: id },
    body: { scope: { focus_chapters: ['第1章'], pages: 3 } },
  });
  expect(patched.status).toBe(200);
  return id;
}

describe('AC-16-5 预算熔断关闭时路由不拦截', () => {
  it('AC-16-5 messages：熔断关闭、daily_budget=15、当日花费超过 15 时仍 200 并调用模型，只写调用日志', async () => {
    await expectCutoffOff();
    const id = await conversation();
    const res = await call(msgR.POST, 'POST', {
      params: { conversationId: id },
      body: { content: '虚构问题' },
    });
    expect([200, 202]).toContain(res.status);
    expect(res.status).toBe(200);
    expect(res.text).toContain('event: done');
    expect(res.text).not.toContain('AI_CIRCUIT_OPEN');
    expectCalled('qa');
    expect(await usage('qa_daily')).toEqual({ used: 1, reserved: 0 });
  });

  it('AC-16-5 organize：熔断关闭、daily_budget=15、当日花费超过 15 时仍 200 并调用模型，只写调用日志', async () => {
    await expectCutoffOff();
    const res = await call(organizeR.POST, 'POST', { body: { source: { text: '虚构笔记' } } });
    expect([200, 202]).toContain(res.status);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ original_text: '虚构笔记' });
    expect(res.body).not.toHaveProperty('code');
    expectCalled('organize');
    expect(await usage('organize_daily')).toEqual({ used: 1, reserved: 0 });
  });

  it('AC-16-5 ppt outline：熔断关闭、daily_budget=15、当日花费超过 15 时仍 200 并调用模型，只写调用日志', async () => {
    await expectCutoffOff();
    const id = await pptReady();
    const res = await call(outline, 'POST', { params: { projectId: id } });
    expect([200, 202]).toContain(res.status);
    expect(res.status).toBe(200);
    expect(res.body?.outline).toHaveLength(3);
    expect(res.body).not.toHaveProperty('code');
    expectCalled('ppt_outline');
    expect(await usage('qa_daily')).toEqual({ used: 1, reserved: 0 });
  });

  it('AC-16-5 熔断开启且当日花费超过 daily_budget=15 时 messages、organize、ppt outline 被拦截且不调用模型', async () => {
    rig = mount(true);
    const cfg = await rig.config.get();
    expect(cfg.circuit_enabled).toBe(true);
    expect(cfg.daily_budget_usd).toBe(BUDGET);
    expect(await rig.log.todaySpendUsd()).toBeGreaterThan(BUDGET);

    const id = await conversation();
    const msg = await call(msgR.POST, 'POST', {
      params: { conversationId: id },
      body: { content: '虚构问题' },
    });
    const org = await call(organizeR.POST, 'POST', { body: { source: { text: '虚构笔记' } } });
    const pptId = await pptReady();
    const ppt = await call(outline, 'POST', { params: { projectId: pptId } });

    for (const res of [msg, org, ppt]) {
      expect(res.status).toBe(503);
      expect(res.body).toMatchObject({ code: 'AI_CIRCUIT_OPEN' });
    }
    expect(rig.provider.calls).toEqual([]);
    expect(rig.log.rows).toEqual([]);
    expect(rig.events.rows.map((row) => row.name)).toContain('llm_circuit_open');
    expect(await usage('qa_daily')).toEqual({ used: 0, reserved: 0 });
    expect(await usage('organize_daily')).toEqual({ used: 0, reserved: 0 });
  });
});
