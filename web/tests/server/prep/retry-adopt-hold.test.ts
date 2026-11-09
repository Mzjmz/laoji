/**
 * 流水线已有一条 reserved 的 jobprep_daily（idem 不是 retry-ledger）。
 * 重试必须更新这一行。再插一条 reserved 会撞上 quota_reservation_active_uq。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { shanghaiDayEnd } from '@/server/kb/clock';
import type { Ctx } from '@/server/kb/context';
import { MockEmbedder } from '@/server/kb/embed';
import type { Llm } from '@/server/kb/llm';
import { MemoryRepo } from '@/server/kb/repo/memory';
import type { Repo } from '@/server/kb/repo/types';
import { SupabaseCoreRepo } from '@/server/kb/repo/supabase/core';
import { setBreakdownCards, setBreakdownCircuitReader } from '@/server/prep/breakdown';
import { prepCardDb, setPrepCardDb } from '@/server/prep/cards';
import { setMatchCards } from '@/server/prep/match-service';
import { clearPrepReservations } from '@/server/prep/reservation';
import { SupabasePrepReservationRepo } from '@/server/prep/reservation-supabase';
import { clearRetryLedger, retryJobCard } from '@/server/prep/retry';

const UID = '11111111-1111-4111-8111-111111111111';
const DAY = '2026-11-09';
const AT = Date.parse('2026-11-09T02:00:00.000Z');
const JD = `负责离线数仓与指标口径。${'岗'.repeat(40)}`;
const ZERO = { tokens_in: 0, tokens_cached: 0, tokens_out: 0 };
const SKILLS = [
  { name: 'Hive', kind: 'hard' as const, weight: 40 },
  { name: 'Spark', kind: 'hard' as const, weight: 30 },
  { name: '沟通', kind: 'soft' as const, weight: 30 },
];
const MATCH_OK = {
  skills: [
    { name: 'Hive', level: 'gap', evidence: [] },
    { name: 'Spark', level: 'partial', evidence: [] },
    { name: '沟通', level: 'mastered', evidence: [] },
  ],
};
const PLAN_OK = { checklist: [{ text: '补一条指标口径笔记' }] };

type Row = Record<string, unknown>;
type Filter = { key: string; value: unknown };

/** 只实现 quota_reservation。第二条 reserved 返回 23505，约束名是 quota_reservation_active_uq。 */
function reservationClient(rows: Row[]): SupabaseClient {
  const api = {
    from(table: string) {
      if (table !== 'quota_reservation') throw new Error(`unexpected table ${table}`);
      const filters: Filter[] = [];
      let mode: 'select' | 'update' | 'insert' = 'select';
      let payload: Row | null = null;
      const hit = (row: Row) => filters.every((item) => row[item.key] === item.value);
      const exec = () => {
        if (mode === 'select') {
          const found = rows.filter(hit);
          if (found.length > 1) return { data: null, error: { code: 'PGRST116' } };
          return { data: found[0] ?? null, error: null };
        }
        if (mode === 'update') {
          const found = rows.filter(hit);
          for (const row of found) Object.assign(row, payload);
          return { data: found.map((row) => ({ id: row.id })), error: null };
        }
        const body = { ...(payload ?? {}) };
        const idem = body.idem_key;
        const same = rows.find((row) => row.idem_key === idem);
        if (same) {
          Object.assign(same, body);
          return { data: same, error: null };
        }
        const clash =
          body.status === 'reserved' &&
          rows.some(
            (row) =>
              row.status === 'reserved' &&
              row.kind === body.kind &&
              row.job_card_id === body.job_card_id,
          );
        if (clash) {
          return {
            data: null,
            error: {
              code: '23505',
              message:
                'duplicate key value violates unique constraint "quota_reservation_active_uq"',
            },
          };
        }
        rows.push(body);
        return { data: body, error: null };
      };
      const chain: Record<string, unknown> = {};
      const proxy: unknown = new Proxy(chain, {
        get(_target, prop: string) {
          if (prop === 'then') {
            return (ok: (value: unknown) => unknown) => ok(exec());
          }
          if (prop === 'maybeSingle' || prop === 'single') return () => Promise.resolve(exec());
          return (arg: unknown, extra?: unknown) => {
            if (prop === 'eq') filters.push({ key: String(arg), value: extra });
            else if (prop === 'update') {
              mode = 'update';
              payload = (arg ?? {}) as Row;
            } else if (prop === 'upsert' || prop === 'insert') {
              mode = 'insert';
              payload = (arg ?? {}) as Row;
            } else if (prop !== 'select') throw new Error(`unexpected quota_reservation.${prop}`);
            return proxy;
          };
        },
      });
      return proxy;
    },
  };
  return api as unknown as SupabaseClient;
}

function mix(mem: MemoryRepo, ledger: SupabaseCoreRepo): Repo {
  return new Proxy(mem, {
    get(target, prop, receiver) {
      if (prop === 'getJobprepRetryReservation' || prop === 'saveJobprepRetryReservation') {
        const method = ledger[prop] as (...args: unknown[]) => unknown;
        return method.bind(ledger);
      }
      const value: unknown = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as Repo;
}

function llm(failMatch: boolean): Llm {
  return {
    async chat(req) {
      const bad = failMatch && req.scene === 'job_match';
      const content = bad ? '{}' : JSON.stringify(req.scene === 'job_match' ? MATCH_OK : PLAN_OK);
      return { content, model: 'grok-4.3', attempts: 1, usage: ZERO, cost_usd: 0 };
    },
    async *stream() {
      throw new Error('unused');
    },
  };
}

function ctxOf(repo: Repo, failMatch: boolean): Ctx {
  return {
    repo,
    userId: UID,
    clock: { now: () => new Date(AT) },
    embedder: new MockEmbedder(),
    llm: llm(failMatch),
    rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
  };
}

async function seedCard(): Promise<string> {
  const repo = prepCardDb().repo;
  const row = await repo.create({ user_id: UID, title: '数据开发', jd_text: JD });
  await repo.applyBreakdown(UID, row.id, {
    step_status: { breakdown: 'ok', match: 'pending', plan: 'pending' },
    breakdown_json: { summary: '这个岗位要做离线数仓和指标口径。', skills: SKILLS },
  });
  await repo.applyMatch(UID, row.id, {
    step_status: { breakdown: 'ok', match: 'failed', plan: 'skipped' },
    match_json: null,
    match_score: null,
    match_basis: null,
    confidence: null,
    last_error: 'prep.failed',
  });
  const stored = repo.rows.get(row.id);
  if (!stored) throw new Error('missing card');
  stored.updated_at = '2026-11-10T01:00:00.000Z';
  return row.id;
}

function pipelineRow(cardId: string): Row {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    user_id: UID,
    job_card_id: cardId,
    kind: 'jobprep_daily',
    task_id: 'pipeline-hold',
    idem_key: `jobprep_daily:${cardId}:pipeline-hold`,
    lease_token: '33333333-3333-4333-8333-333333333333',
    quota_date: DAY,
    status: 'reserved',
    phase: 'awaiting_retry',
    expires_at: shanghaiDayEnd(DAY),
    step2_failed_at: new Date(AT).toISOString(),
    release_reason: null,
  };
}

function usageOf(mem: MemoryRepo) {
  const row = mem.usage.get(`${UID}:${DAY}`)?.find((item) => item.key === 'jobprep_daily');
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}

describe('重试沿用流水线预留', () => {
  let rows: Row[];
  let mem: MemoryRepo;

  beforeEach(() => {
    rows = [];
    mem = new MemoryRepo();
    mem.usage.set(`${UID}:${DAY}`, [{ key: 'jobprep_daily', used: 0, reserved: 1 }]);
    delete process.env.PREP_REPO;
    SupabasePrepReservationRepo.bound = null;
    clearRetryLedger();
    clearPrepReservations();
    setPrepCardDb(null);
    setMatchCards(null);
    setBreakdownCards(null);
    setBreakdownCircuitReader(null);
  });
  afterEach(() => {
    delete process.env.PREP_REPO;
    SupabasePrepReservationRepo.bound = null;
    clearRetryLedger();
    clearPrepReservations();
    setPrepCardDb(null);
    setMatchCards(null);
    setBreakdownCards(null);
    setBreakdownCircuitReader(null);
  });

  async function run(failMatch: boolean) {
    const cardId = await seedCard();
    const held = pipelineRow(cardId);
    rows.push(held);
    const ledger = new SupabaseCoreRepo(reservationClient(rows), reservationClient(rows), () => AT);
    const card = await retryJobCard(ctxOf(mix(mem, ledger), failMatch), cardId);
    return { cardId, card, held };
  }

  it('AC-09-17a 重试沿用本卡已有 jobprep_daily 预留，成功后 used 加 1、reserved 回到 0', async () => {
    const { cardId, card, held } = await run(false);
    expect(card.analyze_status).toBe('ready');
    expect(card.step_status).toMatchObject({ breakdown: 'ok', match: 'ok', plan: 'ok' });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: held.id,
      idem_key: held.idem_key,
      task_id: 'pipeline-hold',
      status: 'settled',
      quota_date: DAY,
    });
    expect(rows[0]?.idem_key).not.toBe(`jobprep_daily:${cardId}:retry-ledger`);
    expect(usageOf(mem)).toEqual({ used: 1, reserved: 0 });
  });

  it('AC-09-50 重试再失败仍保持 reserved 与 awaiting_retry，used 与 reserved 不变', async () => {
    const { card, held } = await run(true);
    expect(card.analyze_status).toBe('partial');
    expect(card.step_status).toMatchObject({ match: 'failed', plan: 'skipped' });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: held.id,
      idem_key: held.idem_key,
      status: 'reserved',
      phase: 'awaiting_retry',
      quota_date: DAY,
    });
    expect(usageOf(mem)).toEqual({ used: 0, reserved: 1 });
  });
});
