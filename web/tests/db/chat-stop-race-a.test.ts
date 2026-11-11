/**
 * C-17 a1t 真并发：N=20。每轮新建消息、入队、claim，再 Promise.all(chat_stop, bridge_complete)。
 * 每轮恰好一方胜出。两种结果次数写入 race.log。N 次全同一方仍通过，log 注明。
 * 每轮一行另记 qa_daily 的 reserved_before / reserved_after / used 与该消息 qa_hold。
 * gate() 只认 56100–56999；缺 SUPABASE_URL/.env.gate 硬失败。不启 next/bridge。
 * 不连 3001/3002/5532x。try/finally 只删本用例 job_id。本槽不跑。
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { gate, withUsers } from './local';

const LOG_DIR = 'D:\\codeSpace\\BigModel\\laoji\\tmp\\C-17-a1-r2';
const LOG_FILE = `${LOG_DIR}\\race.log`;
const DATE = '2026-11-10';
const N = 20;
const opened = gate();
if (!opened.db) throw new Error('refuse env: missing SUPABASE_URL or keys (load .env.gate)');
const db = opened.db;

type Win = 'stop' | 'complete';

async function oneRound(
  admin: SupabaseClient,
  userId: string,
  convId: string,
  jobIds: string[],
): Promise<{
  jobId: string;
  win: Win;
  reservedBefore: number;
  reservedAfter: number;
  used: number;
  qaHold: string;
}> {
  const prior = await admin
    .from('quota_usage')
    .select('used,reserved')
    .eq('user_id', userId)
    .eq('date', DATE)
    .eq('key', 'qa_daily')
    .maybeSingle();
  if (prior.error) throw new Error(`quota ${prior.error.code ?? 'failed'}`);
  const reservedBefore = prior.data?.reserved ?? 0;
  const clientKey = crypto.randomUUID();
  const begun = await admin.rpc('chat_begin_user_message', {
    p_user: userId,
    p_conversation: convId,
    p_content: '并发停',
    p_client_key: clientKey,
    p_title: '并发停',
    p_limit: 50,
    p_date: DATE,
  });
  if (begun.error) throw new Error(`begin ${begun.error.code ?? 'failed'}`);
  const messageId = (begun.data as { message?: { id?: string } | null }).message?.id;
  if (!messageId) throw new Error('begin message');
  const enq = await admin.rpc('chat_enqueue_job', {
    p_idempotency_key: messageId,
    p_kind: 'chat',
    p_payload: { text: 'x' },
  });
  if (enq.error) throw new Error(`enqueue ${enq.error.code ?? 'failed'}`);
  const jobId = (enq.data as { job?: { id?: string } | null }).job?.id;
  if (!jobId) throw new Error('enqueue job');
  jobIds.push(jobId);
  const worker = `c17-${crypto.randomUUID()}`;
  const claimed = await admin
    .from('bridge_job')
    .update({
      status: 'running',
      claimed_by: worker,
      claim_expires_at: new Date(Date.now() + 120_000).toISOString(),
      attempts: 1,
    })
    .eq('id', jobId);
  if (claimed.error) throw new Error(`claim ${claimed.error.code ?? 'failed'}`);
  const [stop, done] = await Promise.all([
    admin.rpc('chat_stop', { p_user: userId, p_client_key: clientKey }),
    admin.rpc('bridge_complete', {
      p_id: jobId,
      worker,
      ok: true,
      p_result: { text: 'race-result' },
      p_error: null,
    }),
  ]);
  if (stop.error) throw new Error(`stop ${stop.error.code ?? 'failed'}`);
  if (done.error) throw new Error(`complete ${done.error.code ?? 'failed'}`);
  const job = await admin.from('bridge_job').select('status,result').eq('id', jobId).single();
  const msg = await admin.from('message').select('status,qa_hold').eq('id', messageId).single();
  const quota = await admin
    .from('quota_usage')
    .select('used,reserved')
    .eq('user_id', userId)
    .eq('date', DATE)
    .eq('key', 'qa_daily')
    .maybeSingle();
  const assistants = await admin
    .from('message')
    .select('id')
    .eq('conversation_id', convId)
    .eq('role', 'assistant');
  if (job.error || msg.error || quota.error || assistants.error) throw new Error('read');
  const used = quota.data?.used ?? 0;
  const reserved = quota.data?.reserved ?? 0;
  const saved = job.data?.result != null;
  const status = job.data?.status;
  const qaHold = msg.data?.qa_hold;
  const stopWon =
    status === 'cancelled' &&
    !saved &&
    msg.data?.status === 'failed' &&
    qaHold === 'released' &&
    used === 0 &&
    reserved === reservedBefore;
  const completeWon =
    status === 'succeeded' &&
    saved &&
    msg.data?.status === 'ok' &&
    qaHold === 'held' &&
    used === 0 &&
    reserved === reservedBefore + 1;
  expect(assistants.data ?? []).toEqual([]);
  expect(used > 0 && status === 'cancelled').toBe(false);
  expect(saved && (status === 'cancelled' || qaHold === 'released')).toBe(false);
  expect(stopWon !== completeWon).toBe(true);
  expect((stop.data as { status?: string }).status).toBe(stopWon ? 'cancelled' : 'succeeded');
  if (completeWon) {
    const again = await admin.rpc('chat_stop', { p_user: userId, p_client_key: clientKey });
    if (again.error) throw new Error(`stop again ${again.error.code ?? 'failed'}`);
    expect(again.data).toMatchObject({ status: 'succeeded', message_id: messageId });
    const after = await admin.from('message').select('status,qa_hold').eq('id', messageId).single();
    if (after.error) throw new Error('read after');
    expect(after.data).toMatchObject({ status: 'ok', qa_hold: 'held' });
  }
  return {
    jobId,
    win: stopWon ? 'stop' : 'complete',
    reservedBefore,
    reservedAfter: reserved,
    used,
    qaHold: String(qaHold),
  };
}

describe('chat_stop 与 bridge_complete 真并发', () => {
  it('循环 20 次，每轮恰好一方胜出', async () => {
    mkdirSync(LOG_DIR, { recursive: true });
    await withUsers(db, async ({ admin, a }) => {
      const jobIds: string[] = [];
      let stopWins = 0;
      let completeWins = 0;
      try {
        const inserted = await admin
          .from('conversation')
          .insert({ user_id: a.id, type: 'chat' })
          .select('id')
          .single();
        if (inserted.error || !inserted.data?.id)
          throw new Error(`conversation ${inserted.error?.code ?? 'missing'}`);
        const convId = inserted.data.id;
        for (let round = 1; round <= N; round += 1) {
          const outcome = await oneRound(admin, a.id, convId, jobIds);
          if (outcome.win === 'stop') stopWins += 1;
          else completeWins += 1;
          appendFileSync(
            LOG_FILE,
            `round=${round} winner=${outcome.win} job=${outcome.jobId}` +
              ` reserved_before=${outcome.reservedBefore} reserved_after=${outcome.reservedAfter}` +
              ` used=${outcome.used} qa_hold=${outcome.qaHold}\n`,
          );
        }
        const same = stopWins === N || completeWins === N;
        const note = same ? ' note=N次全是同一方' : '';
        appendFileSync(
          LOG_FILE,
          `summary n=${N} stop=${stopWins} complete=${completeWins}${note}\n`,
        );
        expect(stopWins + completeWins).toBe(N);
      } finally {
        let failed: string | null = null;
        for (const jobId of jobIds) {
          const removed = await admin.from('bridge_job').delete().eq('id', jobId);
          if (removed.error && !failed) failed = removed.error.code ?? 'failed';
        }
        if (failed) throw new Error(`delete job ${failed}`);
      }
    });
  }, 120_000);
});
