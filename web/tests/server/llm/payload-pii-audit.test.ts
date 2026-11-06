/**
 * L4（CI）：qa、organize、jobprep、ppt、job_match 各发一条含手机、邮箱、身份证的虚构输入。
 * 断言打到 provider 的 messages 和 llm_call_log 行都不含这三个原文。
 * 组 GatewayRequest 前用 maskPiiPlaceholders 换成占位符。库里的原文不改。
 * job_match 的条目与自述占位后，含占位符的 quote 仍能通过证据校验。
 * llm_call_log.redacted_count 等于这次替换次数。日志行没有正文。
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
import { generateMatch, setMatchCards } from '@/server/prep/match-service';
import { generateJobQuestions, setQuestionCards } from '@/server/prep/questions-service';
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

function harness(reply?: () => string) {
  const provider = new MockProvider({ reply: (req) => reply?.() ?? replyFor(req.scene) });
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

/**
 * L4（CI）：qa、organize、jobprep、ppt、job_match 各发一条含手机、邮箱、身份证的虚构输入。
 * 断言打到 provider 的 messages 和 llm_call_log 行都不含这三个原文。
 * 组 GatewayRequest 前用 maskPiiPlaceholders 换成占位符。库里的原文不改。
 * job_match 的条目与自述占位后，含占位符的 quote 仍能通过证据校验。
 * llm_call_log.redacted_count 等于这次替换次数。日志行没有正文。
 */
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
    setMatchCards(null);
    setQuestionCards(null);
  });

  afterEach(() => {
    clearRateLimitMemory();
    setServiceClient(null);
    vi.unstubAllEnvs();
    setBreakdownCards(null);
    setBreakdownFlagReader(null);
    setBreakdownCircuitReader(null);
    setMatchCards(null);
    setQuestionCards(null);
  });

  // 提问在 wrapUser 前换成占位符。insertMessage 仍写原文。
  it('L4 qa：提问里的手机、邮箱、身份证原文进入 provider messages', async () => {
    const { provider, log, llm } = harness();
    const { ctx, conv } = await conversation('qa', llm);
    const raw = probeText('虚构提问：');
    const res = await sendMessage(ctx, conv.id, { content: raw });
    expect(res.status).toBe(200);
    const stored = await ctx.repo.listMessages(ctx.userId, conv.id);
    expect(stored.find((m) => m.role === 'user')?.content).toBe(raw);
    assertClean(provider, log, 'qa');
  });

  // source.text 只在 user message 里换成占位符。original_text 仍是原文。
  it('L4 organize：材料里的手机、邮箱、身份证原文进入 provider messages', async () => {
    const { provider, log, llm } = harness();
    const ctx = memCtx(undefined, UID, undefined, llm);
    const raw = probeText('虚构整理材料：周一复盘。');
    const task = await createOrganize(ctx, {
      source: { text: raw },
      allow_split: false,
    });
    expect(task.task_id).toBeTruthy();
    expect(task.original_text).toBe(raw);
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

  // 笔记拼进 user message 前换成占位符。会话消息仍是原文。
  it('L4 ppt：笔记里的手机、邮箱、身份证原文进入 provider messages', async () => {
    const { provider, log, llm } = harness();
    const { ctx, conv } = await conversation('reading', llm);
    const raw = probeText('虚构读书笔记：');
    await ctx.repo.insertMessage({
      conversation_id: conv.id,
      user_id: ctx.userId,
      role: 'user',
      content: raw,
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
    const stored = await ctx.repo.listMessages(ctx.userId, conv.id);
    expect(stored.find((m) => m.role === 'user')?.content).toBe(raw);
    assertClean(provider, log, 'ppt_outline');
  });

  // 条目与自述在进 Map / fence 前占位。校验读同一份，库里的原文仍在。
  it('L4 job_match：知识库条目含手机、邮箱、身份证，provider messages 与 llm_call_log 不含原文，占位 quote 通过校验', async () => {
    vi.stubEnv('PREP_REPO', '');
    let body = '{}';
    const { provider, log, llm } = harness(() => body);
    const ctx = memCtx(undefined, UID, undefined, llm);
    const space = await ctx.repo.insertSpace({
      user_id: ctx.userId,
      name: '虚构空间',
      type: 'custom',
      role_key: null,
      description: null,
      icon: null,
      sort: 0,
      is_system: false,
    });
    const category = await ctx.repo.insertCategory({
      user_id: ctx.userId,
      space_id: space.id,
      parent_id: null,
      name: '笔记',
      sort: 0,
    });
    const add = (title: string, content: string) =>
      ctx.repo.insertEntry({
        user_id: ctx.userId,
        space_id: space.id,
        category_id: category.id,
        title,
        question: null,
        key_points: [],
        content_md: content,
        tags: [],
        difficulty: null,
        source_type: 'manual',
        source_ref_id: null,
        status: 'active',
      });
    const olderRaw = probeText('补取条目：');
    const recentRaw = probeText('虚构知识库条目：');
    const selfRaw = probeText('虚构自述：');
    const older = await add('补取笔记', olderRaw);
    for (let i = 0; i < 4; i += 1) await add(`填充笔记${i}`, '虚构正文，没有号码。');
    const recent = await add('主笔记', recentRaw);
    const quote = '联系电话 [手机]，邮箱 [邮箱]';
    const cards = new MemoryJobCardRepo(() => new Date('2026-10-28T02:00:00.000Z'));
    setMatchCards(cards);
    const card = await cards.create({
      user_id: UID,
      title: '数据开发',
      jd_text: `负责离线数仓与指标口径。${'岗'.repeat(40)}`,
      self_intro: selfRaw,
    });
    await cards.applyBreakdown(UID, card.id, {
      step_status: { breakdown: 'ok', match: 'pending', plan: 'pending' },
      breakdown_json: {
        skills: [
          { name: 'Hive', kind: 'hard', weight: 40 },
          { name: 'Spark', kind: 'hard', weight: 30 },
          { name: '沟通', kind: 'soft', weight: 30 },
        ],
      },
    });
    body = JSON.stringify({
      skills: [
        {
          name: 'Hive',
          level: 'mastered',
          evidence: [
            { type: 'entry', ref_id: recent.id, quote },
            { type: 'entry', ref_id: older.id, quote },
            { type: 'self', ref_id: card.id, quote },
          ],
        },
      ],
    });
    const saved = await generateMatch(ctx, card.id);
    expect(saved.step_status?.match).toBe('ok');
    const kept = (saved.match?.skills ?? []).flatMap((skill) => skill.evidence ?? []);
    expect(kept).toEqual(
      expect.arrayContaining([
        { type: 'entry', ref_id: recent.id, quote },
        { type: 'entry', ref_id: older.id, quote },
        { type: 'self', ref_id: card.id, quote },
      ]),
    );
    expect((await ctx.repo.getEntry(ctx.userId, recent.id))?.content_md).toBe(recentRaw);
    expect((await ctx.repo.getEntry(ctx.userId, older.id))?.content_md).toBe(olderRaw);
    expect(saved.self_intro).toBe(selfRaw);
    const blob = blobOf(provider, log.rows);
    expect(blob.messages).toContain(`<entry id="${recent.id}">`);
    expect(blob.messages).toContain(`<self id="${card.id}">`);
    expect(blob.messages).toContain(quote);
    expect(blob.messages).not.toContain(older.id);
    assertClean(provider, log, 'job_match');
  });

  it('L4 jobprep：没有手机、邮箱、身份证时 redacted_count 为 0，日志无正文', async () => {
    const { provider, log, llm } = harness();
    const ctx = memCtx(undefined, UID, undefined, llm);
    const cards = new MemoryJobCardRepo(() => new Date('2026-10-28T02:00:00.000Z'));
    setBreakdownCards(cards);
    setBreakdownFlagReader(async () => OFF);
    const jd = `负责离线数仓与指标口径的虚构岗位。${'岗'.repeat(40)}`;
    const card = await cards.create({
      user_id: UID,
      title: '数据开发',
      jd_text: jd,
    });
    const saved = await generateBreakdown(ctx, card.id);
    expect(saved.step_status?.breakdown).toBe('ok');
    expect(provider.calls.length).toBeGreaterThan(0);
    expect(log.rows.length).toBeGreaterThan(0);
    expect(log.rows.every((row) => row.redacted_count === 0)).toBe(true);
    expect(log.rows.every((row) => row.scene === 'job_analyze')).toBe(true);
    const rows = JSON.stringify(log.rows);
    expect(rows).not.toContain('离线数仓');
    expect(rows).not.toContain('messages');
    expect(
      provider.calls.some((call) =>
        call.messages.some((message) => message.content.includes('离线数仓')),
      ),
    ).toBe(true);
  });

  it('L4 job_match：JD 里的三个虚构号码写入 redacted_count', async () => {
    vi.stubEnv('PREP_REPO', '');
    const body = JSON.stringify({
      skills: [{ name: 'Hive', level: 'mastered', evidence: [] }],
    });
    const { provider, log, llm } = harness(() => body);
    const ctx = memCtx(undefined, UID, undefined, llm);
    const cards = new MemoryJobCardRepo(() => new Date('2026-10-28T02:00:00.000Z'));
    setMatchCards(cards);
    const card = await cards.create({
      user_id: UID,
      title: '数据开发',
      jd_text: probeText('负责离线数仓与指标口径的虚构岗位。'),
    });
    await cards.applyBreakdown(UID, card.id, {
      step_status: { breakdown: 'ok', match: 'pending', plan: 'pending' },
      breakdown_json: {
        skills: [
          { name: 'Hive', kind: 'hard', weight: 40 },
          { name: 'Spark', kind: 'hard', weight: 30 },
          { name: '沟通', kind: 'soft', weight: 30 },
        ],
      },
    });
    const saved = await generateMatch(ctx, card.id);
    expect(saved.step_status?.match).toBe('ok');
    assertClean(provider, log, 'job_match');
  });

  it('L4 job_questions：JD 里的三个虚构号码写入 redacted_count', async () => {
    vi.stubEnv('PREP_REPO', '');
    const { provider, log, llm } = harness();
    const ctx = memCtx(undefined, UID, undefined, llm);
    ctx.repo.featureQuestionsEnabled = true;
    const cards = new MemoryJobCardRepo(() => new Date('2026-10-28T02:00:00.000Z'));
    setQuestionCards(cards);
    const card = await cards.create({
      user_id: UID,
      title: '数据开发',
      jd_text: probeText('负责离线数仓与指标口径的虚构押题岗位。'),
    });
    const res = await generateJobQuestions(ctx, card.id);
    expect(res.status).toBe(202);
    assertClean(provider, log, 'job_questions');
  });
});
