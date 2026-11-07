import { afterEach, beforeEach } from 'vitest';
import { setDeps } from '@/server/kb/context';
import { MockEmbedder } from '@/server/kb/embed';
import type { Llm } from '@/server/kb/llm';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { clearRateLimitMemory } from '@/server/http/rate-limit';
import {
  ConfigProvider,
  InMemoryLogWriter,
  LLMGateway,
  MockProvider,
  StaticConfigSource,
} from '@/server/llm';
import type { ProviderRequest } from '@/server/llm/types';
import {
  setBreakdownCards,
  setBreakdownCircuitReader,
  setBreakdownFlagReader,
} from '@/server/prep/breakdown';
import { prepCardDb, setPrepCardDb } from '@/server/prep/cards';
import { setMatchCards } from '@/server/prep/match-service';
import {
  MemoryPrepReservationRepo,
  prepIdemKey,
  setPrepReservations,
  type ReservationPhase,
} from '@/server/prep/pipeline';
import type { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import type { CardRedactFailReason, CardRedactStatus, JobCardRow } from '@/server/prep/repo/types';
import { memCtx, UID } from '../kb/helpers';

export const DAY = '2026-10-28';
export const JD = `负责离线数仓与指标口径。${'岗'.repeat(40)}`;
const SNAP = '熟悉 Hive 与指标口径，做过离线链路。';
const good = {
  summary: '这个岗位要做离线数仓和指标口径。',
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
};
const matchOk = {
  skills: [
    { name: 'Hive', level: 'gap', evidence: [] },
    { name: 'Spark', level: 'partial', evidence: [] },
    { name: '沟通', level: 'mastered', evidence: [] },
  ],
};
const planOk = { checklist: [{ text: '补一条指标口径笔记' }] };
type Mode = 'ok' | 'step1' | 'step2';

export function usage(repo: MemoryRepo) {
  const row = repo.usage.get(`${UID}:${DAY}`)?.find((item) => item.key === 'jobprep_daily');
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}

export function freeEvents(repo: MemoryRepo, jobCardId?: string) {
  return repo.events.filter(
    (event) =>
      event.name === 'j14_free_regen_used' &&
      (jobCardId === undefined || event.props.job_card_id === jobCardId),
  );
}

export function resetPrep(): void {
  clearRateLimitMemory();
  setBreakdownCards(null);
  setMatchCards(null);
  setBreakdownFlagReader(null);
  setBreakdownCircuitReader(null);
  setDeps(null);
  setPrepReservations(null);
  setPrepCardDb(null);
}

export function usePrepHooks(): void {
  beforeEach(resetPrep);
  afterEach(resetPrep);
}

export function install() {
  const repo = new MemoryRepo();
  const jobCards = prepCardDb().repo;
  let mode: Mode = 'ok';
  const provider = new MockProvider({
    reply: (req: ProviderRequest) => {
      if (req.scene === 'job_analyze') {
        return JSON.stringify(mode === 'step1' ? { summary: '只有一段' } : good);
      }
      if (req.scene === 'job_match') return JSON.stringify(mode === 'step2' ? {} : matchOk);
      return JSON.stringify(planOk);
    },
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
  const ctx = memCtx(repo, UID, new MockEmbedder(), llm);
  setDeps({
    repo,
    clock: ctx.clock,
    embedder: ctx.embedder,
    llm,
    tokens: { verify: async () => UID },
    rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
  });
  setBreakdownCards(jobCards);
  setMatchCards(jobCards);
  setBreakdownFlagReader(async () => ({
    feature_p1_1b_enabled: false,
    feature_p1_1d_enabled: false,
  }));
  const book = new MemoryPrepReservationRepo();
  setPrepReservations(book);
  return {
    repo,
    jobCards,
    provider,
    ctx,
    book,
    setMode(next: Mode) {
      mode = next;
    },
  };
}

function edit(
  row: JobCardRow,
  redact_status: CardRedactStatus,
  redact_fail_reason: CardRedactFailReason,
  resume_snapshot: string | null,
) {
  return {
    title: row.title,
    company: row.company,
    jd_text: row.jd_text,
    jd_file_id: row.jd_file_id,
    resume_file_id: row.resume_file_id,
    resume_snapshot,
    self_intro: row.self_intro,
    stale: row.stale,
    updated_at: row.updated_at,
    redact_status,
    redact_fail_reason,
  };
}

/** 曾经 failed，再写成带快照的 ok。这是唯一会把 pending 置 true 的写入。 */
export function grant(jobCards: MemoryJobCardRepo, row: JobCardRow) {
  const failed = jobCards.writeEdit(UID, row.id, edit(row, 'failed', 'timeout', null));
  if (!failed) throw new Error('failed edit');
  const saved = jobCards.writeEdit(UID, row.id, edit(failed, 'ok', null, SNAP));
  if (!saved?.j14_free_pending || saved.j14_free_regen_used) throw new Error('not eligible');
  return saved;
}

export function createCard(jobCards: MemoryJobCardRepo) {
  return jobCards.create({ user_id: UID, title: '数据开发', jd_text: JD });
}

export function seedReservation(
  book: MemoryPrepReservationRepo,
  jobCardId: string,
  taskId: string,
  phase: ReservationPhase,
) {
  book.insert({
    id: taskId,
    user_id: UID,
    job_card_id: jobCardId,
    kind: 'jobprep_daily',
    task_id: taskId,
    idem_key: prepIdemKey('jobprep_daily', jobCardId, taskId),
    status: 'reserved',
    phase,
    quota_date: DAY,
    release_reason: null,
  });
}
