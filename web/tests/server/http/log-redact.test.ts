/** T52-06：日志工具吃进手机、邮箱、身份证样例后，输出里不再有原文（开发规范 §8）。 */
import { describe, expect, it, vi } from 'vitest';
import { scrubLogRecord } from '@/server/http/log-redact';
import { errorResponse } from '@/server/http/respond';
import {
  InMemoryEventWriter,
  InMemoryLogWriter,
  PgEventWriter,
  PgLogWriter,
  type LlmCallLogRow,
} from '@/server/llm/log';
import { makeLogger } from '@/server/resume/safe-log';

const PHONE = '13800138000';
const EMAIL = 'probe.user@fictional.test';
const ID = '310115199506121234';
const SPACED_ID = '310115 19950612 1234';
const NOT_ID = '310115199506121230';
const PROBES = [PHONE, EMAIL, ID, SPACED_ID];

function absent(text: string) {
  for (const probe of PROBES) expect(text, probe).not.toContain(probe);
}

const baseRow = (): LlmCallLogRow => ({
  user_id: '11111111-1111-4111-8111-111111111111',
  job_card_id: '22222222-2222-4222-8222-222222222222',
  scene: 'job_match',
  step: 2,
  model: 'grok-4.3',
  reasoning: 'low',
  tokens_in: 1,
  tokens_cached: 0,
  tokens_out: 1,
  cost_usd: 0,
  latency_ms: 1,
  ok: true,
  counted: false,
  redacted_count: 0,
  attempt: 1,
  error: null,
});

describe('log redaction samples', () => {
  it('scrubLogRecord 掩掉手机、邮箱和身份证，无效 18 位号码保留', () => {
    const packed = `联系 ${PHONE} ${EMAIL} ${ID}`;
    const out = scrubLogRecord({
      reason: packed,
      note: PHONE,
      mail: EMAIL,
      code: ID,
      spaced: SPACED_ID,
      task: NOT_ID,
      day: '2026-11-06',
      n: 2,
    });
    expect(out).toEqual({ task: NOT_ID, day: '2026-11-06', n: 2 });
    absent(JSON.stringify(out));
  });

  it('makeLogger 掩掉手机、邮箱和身份证，短白名单行仍在', () => {
    const lines: string[] = [];
    const log = makeLogger((line) => lines.push(line));
    log('resume_redact_failed', { reason: PHONE, code: 'PHONE', task: 'BE-6' });
    log('resume_redact_failed', { reason: EMAIL, code: 'EMAIL', task: 'BE-6' });
    log('resume_redact_failed', { reason: ID, code: 'ID', task: 'BE-6' });
    log('resume_redact_failed', { reason: SPACED_ID, code: 'SPACED', task: 'BE-6' });
    log(`note ${PHONE} ${EMAIL} ${ID}`, { reason: NOT_ID, code: 'KEEP', task: 'BE-6' });
    expect(lines.map((line) => JSON.parse(line))).toEqual([
      { event: 'resume_redact_failed', code: 'PHONE', task: 'BE-6' },
      { event: 'resume_redact_failed', code: 'EMAIL', task: 'BE-6' },
      { event: 'resume_redact_failed', code: 'ID', task: 'BE-6' },
      { event: 'resume_redact_failed', code: 'SPACED', task: 'BE-6' },
      { event: 'dropped', reason: NOT_ID, code: 'KEEP', task: 'BE-6' },
    ]);
    absent(lines.join('\n'));
  });

  it('llm/log 调用行和事件掩掉手机、邮箱和身份证，列和金额保留', async () => {
    const clean = baseRow();
    const mem = new InMemoryLogWriter();
    await mem.write(clean);
    await mem.write({ ...clean, error: `${PHONE} ${EMAIL} ${ID}` });
    await mem.write({ ...clean, error: SPACED_ID, user_id: ID });
    await mem.write({ ...clean, error: NOT_ID });
    expect(mem.rows[0]).toEqual(clean);
    expect(mem.rows[1]).toEqual({ ...clean, error: null });
    expect(mem.rows[2]).toEqual({ ...clean, error: null, user_id: null });
    expect(mem.rows[3]).toEqual({ ...clean, error: NOT_ID });
    absent(JSON.stringify(mem.rows));

    const calls: { sql: string; params: unknown[] }[] = [];
    const query = async (sql: string, params: unknown[]) => {
      calls.push({ sql, params });
      return { rows: [] as Record<string, unknown>[] };
    };
    await new PgLogWriter({ query }).write({ ...clean, error: ID, model: EMAIL });
    expect(calls[0]!.params[4]).toBe('grok-4.3');
    expect(calls[0]!.params[15]).toBeNull();
    absent(JSON.stringify(calls));

    const events = new InMemoryEventWriter();
    await events.write('llm_circuit_open', {
      spent_usd: 1.5,
      budget_usd: 15,
      phone: PHONE,
      email: EMAIL,
      reason: ID,
      note: SPACED_ID,
      day: NOT_ID,
    });
    await events.write(`circuit ${EMAIL} ${ID}`, { spent_usd: 2, day: '2026-11-06' });
    expect(events.rows).toEqual([
      {
        name: 'llm_circuit_open',
        props: { spent_usd: 1.5, budget_usd: 15, day: NOT_ID },
      },
      { name: 'dropped', props: { spent_usd: 2, day: '2026-11-06' } },
    ]);
    const eventCalls: { sql: string; params: unknown[] }[] = [];
    await new PgEventWriter({
      query: async (sql, params) => {
        eventCalls.push({ sql, params });
        return { rows: [] };
      },
    }).write('llm_circuit_open', { spent_usd: 1, reason: `${PHONE} ${ID}` });
    expect(eventCalls[0]).toEqual({
      sql: 'insert into event (user_id, name, props) values (null, $1, $2::jsonb)',
      params: ['llm_circuit_open', JSON.stringify({ spent_usd: 1 })],
    });
    absent(JSON.stringify(events.rows) + JSON.stringify(eventCalls));
  });

  it('respond 日志掩掉当作 request_id 的手机、邮箱和身份证，安全的 request_id 保留', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const requestId of [PHONE, EMAIL, ID, SPACED_ID]) {
      const res = errorResponse(new Error(requestId), requestId);
      expect(res.status).toBe(500);
      expect(((await res.json()) as { code: string }).code).toBe('INTERNAL_ERROR');
    }
    absent(JSON.stringify(spy.mock.calls));
    expect(spy.mock.calls).toEqual([
      [JSON.stringify({ code: 'INTERNAL_ERROR', error_name: 'Error' })],
      [JSON.stringify({ code: 'INTERNAL_ERROR', error_name: 'Error' })],
      [JSON.stringify({ code: 'INTERNAL_ERROR', error_name: 'Error' })],
      [JSON.stringify({ code: 'INTERNAL_ERROR', error_name: 'Error' })],
    ]);
    spy.mockClear();
    errorResponse(new Error('secret stack'), 'rid-2');
    expect(spy.mock.calls).toEqual([
      [
        JSON.stringify({
          request_id: 'rid-2',
          code: 'INTERNAL_ERROR',
          error_name: 'Error',
        }),
      ],
    ]);
    spy.mockClear();
    errorResponse(Object.assign(new Error('db error 23505'), { code: 'IGNORED' }), 'rid-d');
    const hit = JSON.parse(String(spy.mock.calls[0]?.[0])) as Record<string, unknown>;
    expect(hit.db_code).toBe('23505');
    expect(JSON.stringify(hit)).not.toMatch(/error_code|IGNORED|db error/);
    spy.mockClear();
    errorResponse(Object.assign(new Error('nope'), { code: '23505' }), 'rid-e');
    expect(JSON.stringify(spy.mock.calls[0]?.[0])).not.toMatch(/db_code|error_code|23505/);
    spy.mockRestore();
  });
});
