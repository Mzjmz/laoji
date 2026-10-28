/** 每日清扫把过期 pending 标 failed 后，释放匹配预留，与上传终态同一条通知。 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POST } from '@/app/api/v1/job-cards/[jobCardId]/match/route';
import { setDeps } from '@/server/kb/context';
import { MockEmbedder } from '@/server/kb/embed';
import type { Llm } from '@/server/kb/llm';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { ConfigProvider, LLMGateway, MockProvider, StaticConfigSource } from '@/server/llm';
import { InMemoryLogWriter } from '@/server/llm/log';
import { setMatchCards, setMatchRedact } from '@/server/prep/match-service';
import { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import { sweepStaleRedactPending } from '@/server/resume/cleanup';
import type { PipelineDeps } from '@/server/resume/upload-pipeline';
import { makeLogger } from '@/server/resume/safe-log';
import { memCtx, UID } from '../kb/helpers';
import { call, TOKEN } from '../kb/route-helpers';
import { makeFakes } from './fakes';

const JD = `负责离线数仓与指标口径。${'岗'.repeat(40)}`;
const SNAP = '三年Hive数仓经验负责指标口径';
const DAY = '2026-10-28';

function usage(repo: MemoryRepo) {
  const row = repo.usage.get(`${UID}:${DAY}`)?.find((item) => item.key === 'jobprep_daily');
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}

function install() {
  const repo = new MemoryRepo();
  memCtx(repo);
  const cards = new MemoryJobCardRepo(() => new Date(`${DAY}T02:00:00.000Z`));
  const provider = new MockProvider({
    reply: () => JSON.stringify({ skills: [{ name: 'Hive', level: 'mastered', evidence: [] }] }),
  });
  const gw = new LLMGateway({
    provider,
    config: new ConfigProvider(new StaticConfigSource({}), 0),
    log: new InMemoryLogWriter(),
    env: { TEST_HOOKS_ENABLED: 'true', APP_ENV: 'dev' },
    sleep: async () => {},
    timeoutMsOverride: 30,
  });
  const llm: Llm = {
    chat: (req) => gw.chat(req),
    async *stream() {
      throw new Error('unused');
    },
  };
  setDeps({
    repo,
    clock: { now: () => new Date(`${DAY}T02:00:00.000Z`) },
    embedder: new MockEmbedder(),
    llm,
    tokens: { verify: async (t) => (t === TOKEN ? UID : null) },
    rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
  });
  setMatchCards(cards);
  return { repo, cards, provider };
}

async function ready(cards: MemoryJobCardRepo, title: string) {
  const card = await cards.create({
    user_id: UID,
    title,
    jd_text: JD,
    resume_file_id: null,
    resume_snapshot: SNAP,
    self_intro: null,
  });
  await cards.applyBreakdown(UID, card.id, {
    step_status: { breakdown: 'ok', match: 'ok', plan: 'ok' },
    breakdown_json: { skills: [{ name: 'Hive', kind: 'hard', weight: 100 }] },
  });
  return card;
}

function link(cards: MemoryJobCardRepo, cardId: string, fileId: string) {
  const live = cards.rows.get(cardId);
  if (!live) throw new Error('missing card');
  live.resume_file_id = fileId;
}

function post(id: string) {
  return call(POST, 'POST', { path: `/api/v1/job-cards/${id}/match`, params: { jobCardId: id } });
}

/** 脱敏还在 pending 时点两次匹配，只留下一笔预留，模型不跑。 */
async function arm(cardId: string) {
  await setMatchRedact(cardId, 'pending');
  expect((await post(cardId)).status).toBe(409);
  expect((await post(cardId)).status).toBe(409);
}

function staleResume() {
  const f = makeFakes();
  const deps: PipelineDeps = {
    repo: f.repo,
    storage: f.storage,
    parser: f.parser,
    log: makeLogger(() => {}),
    newKey: (userId) => `${userId}/resume-key`,
  };
  return { f, deps };
}

async function insertPending(deps: PipelineDeps, key: string) {
  const row = await deps.repo.insertUploadFile({
    user_id: UID,
    purpose: 'resume',
    filename: 'a.md',
    mime: 'text/markdown',
    size: 1,
    storage_key: key,
    parse_status: 'done',
    extracted_text: '原文',
    extracted_text_len: 2,
    resume_text_redacted: null,
    redact_status: 'pending',
    redacted_count: 0,
    parse_fail_reason: null,
    redact_fail_reason: null,
    file_deleted_at: null,
    resume_deleted_at: null,
    delete_attempts: 0,
  });
  return row;
}

describe('每日清扫释放 pending 匹配预留', () => {
  beforeEach(() => {
    setMatchCards(null);
    setDeps(null);
  });
  afterEach(() => {
    setMatchCards(null);
    setDeps(null);
  });

  it('AC-09-30 清扫过期 pending 简历时释放该卡的匹配预留，不跑匹配、不计 jobprep', async () => {
    const { repo, cards, provider } = install();
    const { f, deps } = staleResume();
    const file = await insertPending(deps, 'stale');
    f.objects.set('stale', new Uint8Array([1]));
    const first = await ready(cards, '数据开发');
    const second = await ready(cards, '另一张卡');
    const other = await ready(cards, '别的岗位');
    link(cards, first.id, file.id);
    link(cards, second.id, file.id);
    link(cards, other.id, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    await arm(first.id);
    await arm(second.id);
    await arm(other.id);
    expect(provider.calls).toHaveLength(0);
    expect(usage(repo)).toEqual({ used: 0, reserved: 3 });

    expect(await sweepStaleRedactPending(deps, new Date(Date.now() + 31_000))).toBe(1);

    expect(f.rows.get(file.id)).toMatchObject({
      redact_status: 'failed',
      redact_fail_reason: 'timeout',
      extracted_text: null,
    });
    expect(provider.calls).toHaveLength(0);
    // 两张引用过期简历的卡各释放一笔。另一张卡的预留还在，不另跑、不另扣。
    expect(usage(repo)).toEqual({ used: 0, reserved: 1 });
    expect(cards.rows.get(first.id)).toMatchObject({ match_score: null, match_json: null });
    expect(cards.rows.get(second.id)).toMatchObject({ match_score: null, match_json: null });
  });

  it('AC-09-30 清扫没有 pending 匹配时不占额度、不跑匹配', async () => {
    const { repo, cards, provider } = install();
    const { deps } = staleResume();
    const file = await insertPending(deps, 'stale');
    const card = await ready(cards, '数据开发');
    link(cards, card.id, file.id);
    await setMatchRedact(card.id, 'pending');
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });

    expect(await sweepStaleRedactPending(deps, new Date(Date.now() + 31_000))).toBe(1);
    expect(await sweepStaleRedactPending(deps, new Date(Date.now() + 31_000))).toBe(0);

    expect(provider.calls).toHaveLength(0);
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
    expect(cards.rows.get(card.id)).toMatchObject({ match_score: null, match_json: null });
  });
});
