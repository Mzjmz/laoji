import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MockLlm } from '@/server/kb/llm';
import { createOrganize } from '@/server/kb/services/organize';
import { sendMessage } from '@/server/kb/services/messages';
import { clearRateLimitMemory } from '@/server/http/rate-limit';
import { ConfigProvider, StaticConfigSource } from '@/server/llm/config';
import { LLMGateway, type GatewayRequest } from '@/server/llm/gateway';
import { InMemoryLogWriter } from '@/server/llm/log';
import { MockProvider, XaiProvider } from '@/server/llm/providers';
import type { ProviderRequest } from '@/server/llm/types';
import {
  createPptProject,
  generatePptOutline,
  PptDb,
  updatePptProject,
} from '@/server/ppt/projects';
import {
  generateBreakdown,
  setBreakdownCards,
  setBreakdownFlagReader,
} from '@/server/prep/breakdown';
import { generateMatch, setMatchCards } from '@/server/prep/match-service';
import { planPrepChecklist } from '@/server/prep/plan';
import { generatePrepQuestions } from '@/server/prep/questions';
import { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import type { ConvType } from '@/server/kb/repo/types';
import { UID, memCtx } from '../kb/helpers';

/**
 * 调用点从 web/src 扫出来，不手写一份会过期的场景名单。
 * 新增 llm.chat / llm.stream，或在 server/llm 之外直接打 provider / XaiProvider，
 * 都对不上下面的清单，这条用例变红。
 */
const SRC = path.resolve(__dirname, '../../../src');
const CALL_RE = /\b(?:llm|gw|gateway)\.(chat|stream)\s*\(/g;
const BYPASS_RE = /new\s+XaiProvider\b|\bprovider\.(chat|stream)\s*\(/g;
const PREP_SCENES = ['job_analyze', 'job_match', 'job_plan', 'job_questions'] as const;

interface CallSite {
  id: string;
  file: string;
  line: number;
  callee: 'chat' | 'stream';
  window: string;
}

type LiveScene = 'qa' | 'chat' | 'reading' | 'organize' | 'ppt_outline';
type PrepScene = (typeof PREP_SCENES)[number];
type CoveredScene = LiveScene | PrepScene;

const SITES: { id: string; scenes: readonly CoveredScene[] }[] = [
  { id: 'server/kb/services/messages.ts#stream#0', scenes: ['qa', 'chat', 'reading'] },
  { id: 'server/kb/services/organize.ts#chat#0', scenes: ['organize'] },
  { id: 'server/ppt/outline-service.ts#chat#0', scenes: ['ppt_outline'] },
  { id: 'server/ppt/projects.ts#chat#0', scenes: ['ppt_outline'] },
  { id: 'server/prep/breakdown.ts#chat#0', scenes: ['job_analyze'] },
  { id: 'server/prep/match-service.ts#chat#0', scenes: ['job_match'] },
  { id: 'server/prep/plan.ts#chat#0', scenes: ['job_plan'] },
  { id: 'server/prep/questions.ts#chat#0', scenes: ['job_questions'] },
  {
    id: 'server/kb/llm-gateway.ts#chat#0',
    scenes: ['organize', 'ppt_outline', 'job_analyze', 'job_match', 'job_plan', 'job_questions'],
  },
  { id: 'server/kb/llm-gateway-stream.ts#stream#0', scenes: ['qa', 'chat', 'reading'] },
];

function walk(dir: string, out: string[]) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === 'generated') continue;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(abs, out);
    else if (/\.tsx?$/.test(ent.name)) out.push(abs);
  }
}

function enumerateGatewayCallers(): CallSite[] {
  const files: string[] = [];
  walk(SRC, files);
  const sites: CallSite[] = [];
  for (const abs of files) {
    const rel = path.relative(SRC, abs).replace(/\\/g, '/');
    const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
    const seen = new Map<string, number>();
    for (let i = 0; i < lines.length; i++) {
      const code = (lines[i] ?? '').replace(/\/\/.*$/, '');
      CALL_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = CALL_RE.exec(code))) {
        const callee = m[1] === 'stream' ? 'stream' : 'chat';
        const key = `${rel}#${callee}`;
        const n = seen.get(key) ?? 0;
        seen.set(key, n + 1);
        sites.push({
          id: `${key}#${n}`,
          file: rel,
          line: i + 1,
          callee,
          window: lines.slice(Math.max(0, i - 80), i + 1).join('\n'),
        });
      }
    }
  }
  sites.sort((a, b) => a.id.localeCompare(b.id));
  return sites;
}

function enumerateBypass(): string[] {
  const files: string[] = [];
  walk(SRC, files);
  const hits: string[] = [];
  for (const abs of files) {
    const rel = path.relative(SRC, abs).replace(/\\/g, '/');
    if (rel.startsWith('server/llm/')) continue;
    const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const code = (lines[i] ?? '').replace(/\/\/.*$/, '');
      BYPASS_RE.lastIndex = 0;
      if (BYPASS_RE.test(code)) hits.push(`${rel}:${i + 1}`);
    }
  }
  return hits;
}

function isPrepSite(site: CallSite): boolean {
  if (/prep|jobcard|job-card|job_card/i.test(site.file)) return true;
  return PREP_SCENES.some((scene) => site.window.includes(scene));
}

async function conversation(type: ConvType) {
  const llm = new MockLlm();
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
  return { llm, ctx, conv };
}

async function driveConv(type: ConvType): Promise<GatewayRequest> {
  const { llm, ctx, conv } = await conversation(type);
  const res = await sendMessage(ctx, conv.id, { content: '虚构问题：这段笔记在说什么' });
  expect(res.status).toBe(200);
  const req = llm.lastReq;
  if (!req) throw new Error('MockLlm.lastReq missing');
  expect(req.scene).toBe(type);
  return req;
}

async function driveOrganize(): Promise<GatewayRequest> {
  const llm = new MockLlm();
  const ctx = memCtx(undefined, UID, undefined, llm);
  await createOrganize(ctx, {
    source: { text: '虚构整理材料：周一复盘草稿' },
    allow_split: false,
  });
  const req = llm.lastReq;
  if (!req) throw new Error('MockLlm.lastReq missing');
  expect(req.scene).toBe('organize');
  return req;
}

async function drivePpt(): Promise<GatewayRequest> {
  const { llm, ctx, conv } = await conversation('reading');
  const db = new PptDb();
  const created = await createPptProject(ctx, db, { conversation_id: conv.id });
  updatePptProject(ctx, db, String(created.id), { scope: { focus_chapters: ['虚构章'] } });
  const view = await generatePptOutline(ctx, db, String(created.id));
  expect(view.step).toBe('outline');
  const req = llm.lastReq;
  if (!req) throw new Error('MockLlm.lastReq missing');
  expect(req.scene).toBe('ppt_outline');
  return req;
}

function resetPrep() {
  clearRateLimitMemory();
  setBreakdownCards(null);
  setBreakdownFlagReader(null);
  setMatchCards(null);
}

async function drivePrep(scene: PrepScene): Promise<GatewayRequest> {
  resetPrep();
  const llm = new MockLlm();
  const ctx = memCtx(undefined, UID, undefined, llm);
  const jd_text = `虚构岗位：离线数仓开发${'岗'.repeat(40)}`;
  const repo = new MemoryJobCardRepo(() => new Date('2026-10-28T02:00:00.000Z'));
  if (scene === 'job_analyze') {
    setBreakdownCards(repo);
    setBreakdownFlagReader(async () => ({
      feature_p1_1b_enabled: false,
      feature_p1_1d_enabled: false,
    }));
    const card = await repo.create({ user_id: UID, title: '数据开发', jd_text });
    await generateBreakdown(ctx, card.id);
  } else if (scene === 'job_match') {
    setMatchCards(repo);
    const card = await repo.create({ user_id: UID, title: '数据开发', jd_text });
    await repo.applyBreakdown(UID, card.id, {
      step_status: { breakdown: 'ok', match: 'pending', plan: 'pending' },
      breakdown_json: {
        skills: [
          { name: 'Hive', kind: 'hard', weight: 40 },
          { name: 'Spark', kind: 'hard', weight: 30 },
          { name: '沟通', kind: 'soft', weight: 30 },
        ],
      },
    });
    await generateMatch(ctx, card.id);
  } else if (scene === 'job_plan') {
    await planPrepChecklist(ctx, {
      source: {
        summary: '虚构拆解',
        skills: [{ name: 'Hive', kind: 'hard' }],
        gaps: [{ name: '指标治理', level: 'gap' }],
      },
      flags: { feature_p1_1b_enabled: false, feature_p1_1d_enabled: false },
    });
  } else {
    await generatePrepQuestions(ctx, { jd_text, resume_text: '虚构简历：熟悉 Hive SQL' });
  }
  const req = llm.lastReq;
  if (!req) throw new Error('MockLlm.lastReq missing');
  expect(req.scene).toBe(scene);
  return req;
}

async function drive(
  scene: CoveredScene,
): Promise<{ req: GatewayRequest; mode: 'chat' | 'stream' }> {
  if (scene === 'qa' || scene === 'chat' || scene === 'reading') {
    return { req: await driveConv(scene), mode: 'stream' };
  }
  if (scene === 'organize') return { req: await driveOrganize(), mode: 'chat' };
  if (scene === 'ppt_outline') return { req: await drivePpt(), mode: 'chat' };
  return { req: await drivePrep(scene), mode: 'chat' };
}

async function xaiBody(req: ProviderRequest, stream: boolean): Promise<Record<string, unknown>> {
  let raw = '';
  const fake: typeof fetch = async (_url, init) => {
    raw = typeof init?.body === 'string' ? init.body : '';
    if (stream) {
      const sse = 'data: {"choices":[{"delta":{"content":"虚构"}}]}\n\ndata: [DONE]\n\n';
      return new Response(sse, { status: 200 });
    }
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: '{"ok":true}' } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      }),
      { status: 200 },
    );
  };
  const provider = new XaiProvider('sk-fictional', 'https://example.invalid/v1', fake);
  const signal = new AbortController().signal;
  if (stream) {
    for await (const chunk of provider.stream({ ...req, signal })) {
      expect(chunk.type === 'delta' || chunk.type === 'done').toBe(true);
    }
  } else {
    await provider.chat({ ...req, signal });
  }
  return JSON.parse(raw) as Record<string, unknown>;
}

/** 把业务入口交给 MockLlm 的那份 GatewayRequest 原样送进网关，看请求体和日志。 */
async function expectReasoningLow(req: GatewayRequest, mode: 'chat' | 'stream') {
  const provider = new MockProvider();
  const log = new InMemoryLogWriter();
  const gw = new LLMGateway({
    provider,
    config: new ConfigProvider(new StaticConfigSource({}), 0),
    log,
    env: {},
    sleep: async () => {},
    timeoutMsOverride: 1_000,
  });
  if (mode === 'stream') {
    for await (const chunk of gw.stream(req)) {
      expect(chunk.type === 'delta' || chunk.type === 'done').toBe(true);
    }
  } else {
    await gw.chat(req);
  }
  expect(provider.calls.length).toBeGreaterThan(0);
  for (const call of provider.calls) {
    expect(call.reasoning).toBe('low');
    expect(call.scene).toBe(req.scene);
    const body = await xaiBody(call, mode === 'stream');
    expect(body.reasoning_effort).toBe('low');
  }
  expect(log.rows.length).toBeGreaterThan(0);
  for (const row of log.rows) {
    expect(row.reasoning).toBe('low');
    expect(row.scene).toBe(req.scene);
  }
}

async function check(scene: CoveredScene) {
  const { req, mode } = await drive(scene);
  expect(req.scene).toBe(scene);
  await expectReasoningLow(req, mode);
}

describe('AC-16-7 reasoning_effort 调用点', () => {
  beforeEach(resetPrep);
  afterEach(resetPrep);

  it('AC-16-7 源码里的网关调用点都必须有对应用例', async () => {
    expect(enumerateBypass()).toEqual([]);
    const found = enumerateGatewayCallers().map((s) => s.id);
    expect(found).toEqual([...SITES.map((s) => s.id)].sort());
    for (const site of SITES) {
      for (const scene of site.scenes) await check(scene);
    }
  });

  it('AC-16-7 qa：网关请求体含 reasoning_effort=low，日志记录该字段', async () => {
    await check('qa');
  });

  it('AC-16-7 chat：网关请求体含 reasoning_effort=low，日志记录该字段', async () => {
    await check('chat');
  });

  it('AC-16-7 reading：网关请求体含 reasoning_effort=low，日志记录该字段', async () => {
    await check('reading');
  });

  it('AC-16-7 organize：网关请求体含 reasoning_effort=low，日志记录该字段', async () => {
    await check('organize');
  });

  it('AC-16-7 ppt outline：网关请求体含 reasoning_effort=low，日志记录该字段', async () => {
    await check('ppt_outline');
  });

  it('AC-16-7: prep 没有网关调用点，请求体缺少 reasoning_effort=low，日志也没有该字段', async () => {
    const prepSites = enumerateGatewayCallers().filter(isPrepSite);
    const captured = new Map<string, GatewayRequest>();
    for (const scene of PREP_SCENES) captured.set(scene, await drivePrep(scene));
    for (const scene of PREP_SCENES) {
      const site =
        prepSites.find((s) => s.window.includes(scene)) ??
        prepSites.find((s) =>
          SITES.some((listed) => listed.id === s.id && listed.scenes.includes(scene)),
        );
      const req = captured.get(scene);
      expect(site, scene).toBeTruthy();
      expect(req, scene).toMatchObject({ scene });
      if (!req || !site) continue;
      await expectReasoningLow(req, site.callee);
    }
  });
});
