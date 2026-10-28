/**
 * L4（CI）：qa、organize、jobprep、ppt 各发一条含手机、邮箱、身份证的虚构输入。
 * 断言打到 provider 的 messages 和 llm_call_log 行都不含这三个原文。
 * qa / organize / ppt 的用户正文没有走 maskPiiPlaceholders，原文进了 provider messages。
 * 这三处用 it.fails 锁住，不改发送实现。jobprep 拆解已替换占位符，用例通过。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Llm } from '@/server/kb/llm';
import { createOrganize } from '@/server/kb/services/organize';
import { sendMessage } from '@/server/kb/services/messages';
import { clearRateLimitMemory } from '@/server/http/rate-limit';
import { setServiceClient } from '@/server/db/supabase';
import { ConfigProvider, StaticConfigSource } from '@/server/llm/config';
import { LLMGateway } from '@/server/llm/gateway';
import { InMemoryLogWriter, type LlmCallLogRow } from '@/server/llm/log';
import { MockProvider } from '@/server/llm/providers';
import type { ChatScene } from '@/server/llm/types';
import {
  generateBreakdown,
  setBreakdownCards,
  setBreakdownCircuitReader,
  setBreakdownFlagReader,
} from '@/server/prep/breakdown';
import { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import type { PrepFeatureSnapshot } from '@/server/prep/truth-strategy';
import {
  createPptProject,
  generatePptOutline,
  PptDb,
  updatePptProject,
} from '@/server/ppt/projects';
import type { ConvType } from '@/server/kb/repo/types';
import { UID, memCtx } from '../kb/helpers';

const PHONE = '13800138000';
const EMAIL = 'probe.user@fictional.test';
const ID_NO = '110101199003078670';
const PROBES = [PHONE, EMAIL, ID_NO] as const;

const OFF: PrepFeatureSnapshot = {
  feature_p1_1b_enabled: false,
  feature_p1_1d_enabled: false,
};

const BREAKDOWN_REPLY = JSON.stringify({
  summary: '这个虚构岗位要做离线数仓和指标口径。',
  skills: [
    { name: 'Hive', kind: 'hard', weight: 40 },
    { name: 'Spark', kind: 'hard', weight: 30 },
    { name: '沟通', kind: 'soft', weight: 30 },
  ],
  career_paths: [
    { track: 'tech_expert', desc: '深耕计算引擎' },
    { track: 'biz_expert', desc: '对齐指标口径' },
    { track: 'general', desc: '数据质量可迁移' },
  ],
});

function probeText(lead: string): string {
  return `${lead}联系电话 ${PHONE}，邮箱 ${EMAIL}，证件号 ${ID_NO}。`;
}

function replyFor(scene: ChatScene): string {
  if (scene === 'organize') {
    return JSON.stringify({
      items: [{ title: '虚构整理', content_md: '虚构正文', key_points: [], tags: [] }],
    });
  }
  if (scene === 'ppt_outline') {
    return JSON.stringify([{ title: '第1页', points: ['要点一', '要点二'] }]);
  }
  if (scene === 'job_analyze') return BREAKDOWN_REPLY;
  return '虚构回答，不含联系方式。';
}

function harness() {
  const provider = new MockProvider({ reply: (req) => replyFor(req.scene) });
  const log = new InMemoryLogWriter();
  const gw = new LLMGateway({
    provider,
    config: new ConfigProvider(new StaticConfigSource({}), 0),
    log,
    env: {},
    sleep: async () => {},
    timeoutMsOverride: 1_000,
  });
  const llm: Llm = {
    chat: (req) => gw.chat(req),
    stream: (req) => gw.stream(req),
  };
  return { provider, log, llm };
}

function blobOf(provider: MockProvider, rows: LlmCallLogRow[]): { messages: string; rows: string } {
  const messages = provider.calls
    .map((call) => call.messages.map((message) => message.content).join('\n'))
    .join('\n');
  return { messages, rows: JSON.stringify(rows) };
}

/** 调用必须发生。原文出现在 messages 或日志行里即失败。 */
function assertClean(provider: MockProvider, log: InMemoryLogWriter, scene: ChatScene) {
  expect(provider.calls.length).toBeGreaterThan(0);
  expect(log.rows.length).toBeGreaterThan(0);
  expect(provider.calls.every((call) => call.scene === scene)).toBe(true);
  expect(log.rows.every((row) => row.scene === scene)).toBe(true);
  const blob = blobOf(provider, log.rows);
  const inRows = PROBES.filter((raw) => blob.rows.includes(raw));
  const inMessages = PROBES.filter((raw) => blob.messages.includes(raw));
  expect(inRows).toEqual([]);
  expect(inMessages).toEqual([]);
}

async function conversation(type: ConvType, llm: Llm) {
  const ctx = memCtx(undefined, UID, undefined, llm);
  const conv = await ctx.repo.insertConversation({
    user_id: ctx.userId,
    type,
    title: null,
    use_kb: false,
    space_scope: { mode: 'all' },
    book_title: type === 'reading' ? '虚构书名甲' : null,
    book_author: type === 'reading' ? '虚构作者乙' : null,
  });
  return { ctx, conv };
}

describe('L4 发模型请求体不含手机、邮箱、身份证原文', () => {
  beforeEach(() => {
    clearRateLimitMemory();
    setServiceClient(null);
    vi.stubEnv('APP_ENV', 'dev');
    vi.stubEnv('VERCEL_ENV', '');
    vi.stubEnv('SUPABASE_URL', '');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    setBreakdownCards(null);
    setBreakdownFlagReader(null);
    setBreakdownCircuitReader(null);
  });

  afterEach(() => {
    clearRateLimitMemory();
    setServiceClient(null);
    vi.unstubAllEnvs();
    setBreakdownCards(null);
    setBreakdownFlagReader(null);
    setBreakdownCircuitReader(null);
  });

  // sendMessage 把 content 原样 wrapUser 后交给网关。
  it.fails('L4 DEFECT qa：提问里的手机、邮箱、身份证原文进入 provider messages', async () => {
    const { provider, log, llm } = harness();
    const { ctx, conv } = await conversation('qa', llm);
    const res = await sendMessage(ctx, conv.id, { content: probeText('虚构提问：') });
    expect(res.status).toBe(200);
    assertClean(provider, log, 'qa');
  });

  // createOrganize 把 source.text 原样放进 user message。
  it.fails('L4 DEFECT organize：材料里的手机、邮箱、身份证原文进入 provider messages', async () => {
    const { provider, log, llm } = harness();
    const ctx = memCtx(undefined, UID, undefined, llm);
    const task = await createOrganize(ctx, {
      source: { text: probeText('虚构整理材料：周一复盘。') },
      allow_split: false,
    });
    expect(task.task_id).toBeTruthy();
    assertClean(provider, log, 'organize');
  });

  it('L4 jobprep：一条含手机、邮箱、身份证的 JD，provider messages 与 llm_call_log 不含原文', async () => {
    const { provider, log, llm } = harness();
    const ctx = memCtx(undefined, UID, undefined, llm);
    const cards = new MemoryJobCardRepo(() => new Date('2026-10-28T02:00:00.000Z'));
    setBreakdownCards(cards);
    setBreakdownFlagReader(async () => OFF);
    const card = await cards.create({
      user_id: UID,
      title: '数据开发',
      jd_text: probeText('负责离线数仓与指标口径的虚构岗位。'),
    });
    const saved = await generateBreakdown(ctx, card.id);
    expect(saved.step_status?.breakdown).toBe('ok');
    assertClean(provider, log, 'job_analyze');
  });

  // generatePptOutline 把会话笔记原样拼进 user message。
  it.fails('L4 DEFECT ppt：笔记里的手机、邮箱、身份证原文进入 provider messages', async () => {
    const { provider, log, llm } = harness();
    const { ctx, conv } = await conversation('reading', llm);
    await ctx.repo.insertMessage({
      conversation_id: conv.id,
      user_id: ctx.userId,
      role: 'user',
      content: probeText('虚构读书笔记：'),
      citations: [],
      no_kb_hit: false,
      card_type: null,
      card_payload: null,
      feedback: null,
      model: null,
      tokens_in: 0,
      tokens_out: 0,
      status: 'ok',
    });
    const db = new PptDb();
    const created = await createPptProject(ctx, db, { conversation_id: conv.id });
    updatePptProject(ctx, db, String(created.id), { scope: { focus_chapters: ['虚构章'] } });
    const view = await generatePptOutline(ctx, db, String(created.id));
    expect(view.step).toBe('outline');
    assertClean(provider, log, 'ppt_outline');
  });
});
