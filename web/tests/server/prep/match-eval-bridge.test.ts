/**
 * 合成样本经 generateMatch（证据校验与落库）写出 source=mock JSONL，再调用 report.mjs。
 * 命令（web/）：npx vitest run tests/server/prep/match-eval-bridge.test.ts
 * 输出 eval/fixtures/bridge-out/。合成样本 + mock 的服务端/评分链回归，不代表真模型质量达标。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { setDeps, type Ctx } from '@/server/kb/context';
import { MockEmbedder, type Embedder } from '@/server/kb/embed';
import type { Llm } from '@/server/kb/llm';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { ConfigProvider, LLMGateway, MockProvider, StaticConfigSource } from '@/server/llm';
import { InMemoryLogWriter } from '@/server/llm/log';
import * as llmProviders from '@/server/llm/providers';
import { generateMatch, quoteMatchesSource, setMatchCards } from '@/server/prep/match-service';
import { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import { clock, memCtx, UID } from '../kb/helpers';

const ROOT = path.resolve(__dirname, '../../../..');
const FIXTURES = path.join(ROOT, 'eval/fixtures');
const OUT = path.join(FIXTURES, 'bridge-out');
const DISCLAIMER = '合成样本 + mock 的服务端/评分链回归，不代表真模型质量达标';
const SKILL = '岗位匹配';
const UNGROUNDED = '无依据编造：候选人曾任火星数据集团首席架构师并独立交付跨洋实时湖仓';
const SUMMARY = '已对照岗位说明，保留简历原文。';

type CaseRow = { id: string; title: string; jd_file: string; resume_file: string };
type Report = {
  kind: string;
  source: string;
  cases: number;
  passed: number;
  failed: number;
  pass_rate: number;
  failed_cases: { id: string; title: string; reasons: string[] }[];
};

function refuseNet(channel: string) {
  return () => {
    throw new Error(`unexpected network: ${channel}`);
  };
}

function guardNetwork(): () => void {
  vi.stubGlobal('fetch', refuseNet('fetch'));
  const spies = [
    vi.spyOn(http, 'request').mockImplementation(refuseNet('http.request') as never),
    vi.spyOn(https, 'request').mockImplementation(refuseNet('https.request') as never),
    vi.spyOn(llmProviders, 'providerFromEnv').mockImplementation(() => {
      throw new Error('refuse live provider');
    }),
    vi.spyOn(llmProviders, 'xaiFromEnv').mockImplementation(() => {
      throw new Error('refuse live provider');
    }),
  ];
  return () => {
    for (const spy of spies) spy.mockRestore();
    vi.unstubAllGlobals();
  };
}

function assertOfflineBridge(input: {
  providerName: string;
  embedder: Embedder;
  repo: unknown;
  cards: unknown;
}): void {
  if (input.providerName !== 'mock') throw new Error('refuse live provider');
  if (!(input.embedder instanceof MockEmbedder)) throw new Error('refuse remote embedder');
  if (!(input.repo instanceof MemoryRepo)) throw new Error('refuse remote repo');
  if (!(input.cards instanceof MemoryJobCardRepo)) throw new Error('refuse remote repo');
}

function readText(rel: string): string {
  return fs.readFileSync(path.join(FIXTURES, rel), 'utf8');
}

function groundedQuote(resume: string): string {
  const line = resume
    .split(/\r?\n/)
    .map((item) => item.trim())
    .find((item) => item.includes('虚构公司') && [...item].length >= 6 && [...item].length <= 120);
  if (!line || !resume.includes(line)) throw new Error('missing grounded quote');
  return line;
}

function resumeFileId(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function keptResumeQuotes(match: unknown): string[] {
  const skills = (match as { skills?: { evidence?: { type?: string; quote?: string }[] }[] } | null)
    ?.skills;
  const quotes: string[] = [];
  for (const skill of skills ?? []) {
    for (const ev of skill.evidence ?? []) {
      if (ev.type === 'resume' && ev.quote) quotes.push(ev.quote);
    }
  }
  return quotes;
}

function install(replies: Map<string, unknown>) {
  const repo = new MemoryRepo();
  const embedder = new MockEmbedder();
  const cards = new MemoryJobCardRepo(() => new Date('2026-10-28T02:00:00.000Z'));
  const provider = new MockProvider({
    reply: (req) => {
      const user = req.messages.find((message) => message.role === 'user')?.content ?? '';
      const hit = [...replies.keys()].find((id) => user.includes(`id="${id}"`));
      if (!hit) throw new Error('refuse live provider');
      return JSON.stringify(replies.get(hit));
    },
  });
  assertOfflineBridge({ providerName: provider.name, embedder, repo, cards });
  const llm: Llm = {
    chat: (req) =>
      new LLMGateway({
        provider,
        config: new ConfigProvider(new StaticConfigSource({}), 0),
        log: new InMemoryLogWriter(),
        env: { TEST_HOOKS_ENABLED: 'true', APP_ENV: 'dev' },
        sleep: async () => {},
        timeoutMsOverride: 30,
      }).chat(req),
    async *stream() {
      throw new Error('unused');
    },
  };
  const ctx: Ctx = { ...memCtx(repo, UID, embedder, llm), embedder, llm };
  setDeps({
    repo,
    clock,
    embedder,
    llm,
    tokens: { verify: async () => null },
    rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
  });
  setMatchCards(cards);
  return { repo, embedder, cards, provider, ctx };
}

function skillReply(fileId: string, quote: string) {
  return {
    skills: [
      { name: SKILL, level: 'mastered', evidence: [{ type: 'resume', ref_id: fileId, quote }] },
    ],
  };
}

async function openCard(
  cards: MemoryJobCardRepo,
  title: string,
  jd: string,
  resume: string,
  fileId: string,
) {
  const card = await cards.create({
    user_id: UID,
    title,
    jd_text: jd,
    resume_file_id: fileId,
    resume_snapshot: resume,
  });
  await cards.applyBreakdown(UID, card.id, {
    step_status: { breakdown: 'ok', match: 'ok', plan: 'ok' },
    breakdown_json: { skills: [{ name: SKILL, kind: 'hard', weight: 100 }] },
  });
  return card;
}

async function runBridge(outDir: string, opts?: { live?: boolean }): Promise<void> {
  if (opts?.live) throw new Error('refuse live provider');
  const prevPrep = process.env.PREP_REPO;
  delete process.env.PREP_REPO;
  const restoreNet = guardNetwork();
  try {
    const cases = readText('cases.jsonl')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as CaseRow);
    expect(cases).toHaveLength(8);
    const replies = new Map<string, unknown>();
    const { repo, embedder, cards, provider, ctx } = install(replies);
    const lines: string[] = [];
    for (const row of cases) {
      const jd = readText(row.jd_file);
      const resume = readText(row.resume_file);
      const quote = groundedQuote(resume);
      expect(quoteMatchesSource(UNGROUNDED, `${jd}\n${resume}`)).toBe(false);
      const fileId = resumeFileId(Number(row.id.slice(3)));
      replies.set(fileId, skillReply(fileId, quote));
      const card = await openCard(cards, row.title, jd, resume, fileId);
      const returned = await generateMatch(ctx, card.id, { charge: true, requireReady: true });
      const stored = await cards.get(UID, card.id);
      expect(stored?.step_status.match).toBe('ok');
      expect(stored?.match_score).toBe(100);
      expect(stored?.match_json).toEqual(returned.match);
      expect(keptResumeQuotes(stored?.match_json)).toEqual([quote]);
      lines.push(
        JSON.stringify({
          case_id: row.id,
          source: 'mock',
          score: stored?.match_score,
          summary: SUMMARY,
          evidence: [{ type: 'resume', quote }],
        }),
      );
    }
    const negId = resumeFileId(99);
    replies.set(negId, skillReply(negId, UNGROUNDED));
    const neg = await openCard(
      cards,
      '负向',
      readText('jd/jr-01.md'),
      readText('resume/jr-01.md'),
      negId,
    );
    await generateMatch(ctx, neg.id, { charge: true, requireReady: true });
    const negRow = await cards.get(UID, neg.id);
    expect(negRow?.step_status.match).toBe('ok');
    expect(keptResumeQuotes(negRow?.match_json)).toEqual([]);
    expect(JSON.stringify(negRow?.match_json)).not.toContain(UNGROUNDED);
    const dropped = repo.events.filter((event) => event.name === 'evidence_validation');
    expect(dropped).toHaveLength(9);
    expect(dropped[8]?.props).toMatchObject({ dropped_count: 1, kept_count: 0 });
    expect(provider.calls).toHaveLength(9);
    expect(provider.calls.every((call) => call.scene === 'job_match')).toBe(true);
    expect(embedder.calls).toBe(0);
    const outputs = `${lines.join('\n')}\n`;
    expect(outputs.includes(UNGROUNDED) || outputs.includes('"source":"recorded"')).toBe(false);
    expect(outputs).not.toBe(readText('recorded/pass.jsonl'));
    fs.mkdirSync(outDir, { recursive: true });
    const responses = path.join(outDir, 'outputs.jsonl');
    fs.writeFileSync(responses, outputs);
    const ran = spawnSync(
      process.execPath,
      [
        path.join(FIXTURES, 'report.mjs'),
        '--cases',
        path.join(FIXTURES, 'cases.jsonl'),
        '--responses',
        responses,
        '--out-dir',
        outDir,
      ],
      { cwd: ROOT, encoding: 'utf8' },
    );
    expect(ran.status, ran.stderr ?? '').toBe(0);
    const written = JSON.parse(fs.readFileSync(path.join(outDir, 'report.json'), 'utf8')) as Report;
    expect(written).toMatchObject({
      kind: 'jd-resume-eval',
      source: 'mock',
      cases: 8,
      passed: 8,
      failed: 0,
      pass_rate: 1,
      failed_cases: [],
    });
    const sha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
    if (sha.status !== 0) throw new Error('git rev-parse failed');
    const baseSha = (sha.stdout ?? '').trim();
    const failureReasons = written.failed_cases.flatMap((row) =>
      row.reasons.map((reason) => `${row.id}:${reason}`),
    );
    fs.writeFileSync(
      path.join(outDir, 'report.json'),
      `${JSON.stringify(
        {
          ...written,
          base_sha: baseSha,
          mock_source: 'MockProvider',
          sample_count: written.cases,
          failure_reasons: failureReasons,
          negative_quote: { result: 'discarded', dropped_count: 1, kept_count: 0 },
          disclaimer: DISCLAIMER,
        },
        null,
        2,
      )}\n`,
    );
    const reasons = failureReasons.length === 0 ? '无' : failureReasons.join('；');
    const extra = `\n## 桥接\n\n${DISCLAIMER}。真模型质量评测仍是单独步骤，本批不调用、不花钱。\n\n| 项 | 值 |\n|---|---|\n| 基线 SHA | ${baseSha} |\n| mock 来源 | MockProvider |\n| 样本数 | ${written.cases} |\n| 通过率 | ${(written.pass_rate * 100).toFixed(1)}% |\n| 失败原因 | ${reasons} |\n`;
    fs.writeFileSync(
      path.join(outDir, 'report.md'),
      `${fs.readFileSync(path.join(outDir, 'report.md'), 'utf8').trimEnd()}\n${extra}`,
    );
  } finally {
    restoreNet();
    setMatchCards(null);
    setDeps(null);
    if (prevPrep === undefined) delete process.env.PREP_REPO;
    else process.env.PREP_REPO = prevPrep;
  }
}

describe('合成样本匹配桥接', () => {
  it('八组样本经 MockProvider 落库后写出 mock 报告，重复结果一致，无依据 quote 被丢弃', async () => {
    fs.rmSync(OUT, { recursive: true, force: true });
    await runBridge(OUT);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't70-06-'));
    try {
      await runBridge(tmp);
      for (const name of ['outputs.jsonl', 'report.json', 'report.md']) {
        expect(fs.readFileSync(path.join(tmp, name), 'utf8')).toBe(
          fs.readFileSync(path.join(OUT, name), 'utf8'),
        );
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    const report = JSON.parse(fs.readFileSync(path.join(OUT, 'report.json'), 'utf8')) as Report & {
      base_sha: string;
      mock_source: string;
      sample_count: number;
      failure_reasons: string[];
      disclaimer: string;
    };
    expect(report.base_sha).toMatch(/^[0-9a-f]{40}$/);
    expect(report).toMatchObject({
      source: 'mock',
      mock_source: 'MockProvider',
      sample_count: 8,
      pass_rate: 1,
      failure_reasons: [],
      disclaimer: DISCLAIMER,
    });
    const md = fs.readFileSync(path.join(OUT, 'report.md'), 'utf8');
    expect(md).toContain('# JD / 简历评测报告');
    expect(md).toContain(DISCLAIMER);
    expect(md).toContain('| 通过率 | 100.0% |');
  });

  it('远程 provider 与 live 来源在桥接入口被拒绝', async () => {
    const embedder = new MockEmbedder();
    const repo = new MemoryRepo();
    const cards = new MemoryJobCardRepo();
    expect(() => assertOfflineBridge({ providerName: 'xai', embedder, repo, cards })).toThrow(
      /refuse live provider/,
    );
    expect(() =>
      assertOfflineBridge({
        providerName: 'mock',
        embedder: { model: 'remote', embed: async () => [] },
        repo,
        cards,
      }),
    ).toThrow(/refuse remote embedder/);
    const blocked = path.join(os.tmpdir(), 't70-06-live');
    await expect(runBridge(blocked, { live: true })).rejects.toThrow(/refuse live provider/);
    expect(fs.existsSync(blocked)).toBe(false);
  });
});
