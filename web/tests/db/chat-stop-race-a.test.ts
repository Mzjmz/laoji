/**
 * C-17 a1 真并发：同一 held 消息上 Promise.all(chat_stop, bridge_complete)。
 * gate() 只认 56100–56999；缺 SUPABASE_URL/.env.gate 硬失败。不启 next/bridge。
 * 不连 3001/3002/5532x。只删本用例 job_id。日志在 laoji\tmp\C-17-BE-race-a。本槽不跑。
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { gate, withUsers } from './local';

const LOG_DIR = 'D:\\codeSpace\\BigModel\\laoji\\tmp\\C-17-BE-race-a';
const DATE = '2026-11-10';
const opened = gate();
if (!opened.db) throw new Error('refuse env: missing SUPABASE_URL or keys (load .env.gate)');
const db = opened.db;

describe('chat_stop 与 bridge_complete 真并发', () => {
  it('只有一方胜出，不会既存结果又按取消放额度', async () => {
    mkdirSync(LOG_DIR, { recursive: true });
    await withUsers(db, async ({ admin, a }) => {
      const inserted = await admin
        .from('conversation')
        .insert({ user_id: a.id, type: 'chat' })
        .select('id')
        .single();
      if (inserted.error || !inserted.data?.id)
        throw new Error(`conversation ${inserted.error?.code ?? 'missing'}`);
      const convId = inserted.data.id;
      const clientKey = crypto.randomUUID();
      const begun = await admin.rpc('chat_begin_user_message', {
        p_user: a.id,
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
        admin.rpc('chat_stop', { p_user: a.id, p_client_key: clientKey }),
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
        .eq('user_id', a.id)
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
      const stopWon =
        status === 'cancelled' &&
        !saved &&
        msg.data?.status === 'failed' &&
        msg.data?.qa_hold === 'released' &&
        used === 0 &&
        reserved === 0;
      const completeWon =
        status === 'succeeded' &&
        saved &&
        msg.data?.status === 'ok' &&
        msg.data?.qa_hold === 'held' &&
        used === 0 &&
        reserved === 1;
      expect(assistants.data ?? []).toEqual([]);
      expect(used > 0 && status === 'cancelled').toBe(false);
      expect(saved && (status === 'cancelled' || msg.data?.qa_hold === 'released')).toBe(false);
      expect((stop.data as { status?: string }).status).toBe(stopWon ? 'cancelled' : 'succeeded');
      if (completeWon) {
        const again = await admin.rpc('chat_stop', { p_user: a.id, p_client_key: clientKey });
        expect(again.data).toMatchObject({ status: 'succeeded', message_id: messageId });
        const after = await admin
          .from('message')
          .select('status,qa_hold')
          .eq('id', messageId)
          .single();
        expect(after.data).toMatchObject({ status: 'ok', qa_hold: 'held' });
      }
      expect(stopWon || completeWon).toBe(true);
      appendFileSync(`${LOG_DIR}\\race.log`, `${jobId} ${a.id} ${status ?? ''}\n`);
      const removed = await admin.from('bridge_job').delete().eq('id', jobId);
      if (removed.error) throw new Error(`delete job ${removed.error.code ?? 'failed'}`);
    });
  }, 30_000);
});
