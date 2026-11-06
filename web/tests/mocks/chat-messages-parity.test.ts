/** T57-01：POST messages 的 retry_of / file_ids 与服务端 messages.ts 的状态码、code、details 对齐。 */
import { describe, expect, it } from 'vitest';
import { createConversation } from '@/lib/chat/api';
import { mockChat } from '@/mocks/fe-b-chat';

const MISSING = '99999999-9999-4999-8999-999999999999';

interface ErrBody {
  code?: string;
  details?: Record<string, unknown>;
}

async function post(id: string, body: unknown, headers?: Record<string, string>) {
  const res = await fetch(`http://localhost/api/v1/conversations/${id}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json: ErrBody | null = null;
  if (text && !text.startsWith('event:')) {
    json = JSON.parse(text) as ErrBody;
  }
  return { res, text, json };
}

async function chatId() {
  const c = await createConversation({ type: 'chat' });
  return c.id!;
}

function assistant(status: 'ok' | 'interrupted' | 'failed') {
  return mockChat.state.messages.find((m) => m.role === 'assistant' && m.status === status);
}

describe('POST messages retry_of / file_ids', () => {
  it('中断的回答可以重试；成功或用户消息 409；不存在或别的会话 404', async () => {
    const id = await chatId();
    const cut = await post(id, { content: '问到一半' }, { 'x-chat-scenario': 'interrupt' });
    expect(cut.res.status).toBe(200);
    const interrupted = assistant('interrupted');
    expect(interrupted?.id).toBeTruthy();
    const used = mockChat.state.qaUsed;
    const retried = await post(id, { content: '再问', retry_of: interrupted?.id });
    expect(retried.res.status).toBe(200);
    expect(retried.text).toContain('event: done');
    expect(mockChat.state.lastSend?.retry_of).toBe(interrupted?.id);
    expect(mockChat.state.qaUsed).toBe(used + 1);

    const ok = assistant('ok');
    const before = mockChat.state.messages.length;
    const again = await post(id, { content: '不行', retry_of: ok?.id });
    expect(again.res.status).toBe(409);
    expect(again.res.headers.get('content-type') ?? '').not.toContain('text/event-stream');
    expect(again.json).toMatchObject({
      code: 'STATE_CONFLICT',
      details: { reason: 'not_interrupted' },
    });
    expect(mockChat.state.messages).toHaveLength(before);
    expect(mockChat.state.qaUsed).toBe(used + 1);

    const user = mockChat.state.messages.find((m) => m.role === 'user');
    const userRetry = await post(id, { content: '用户消息', retry_of: user?.id });
    expect(userRetry.res.status).toBe(409);
    expect(userRetry.json).toMatchObject({
      code: 'STATE_CONFLICT',
      details: { reason: 'not_interrupted' },
    });

    const missing = await post(id, { content: '没有', retry_of: MISSING });
    expect(missing.res.status).toBe(404);
    expect(missing.json).toMatchObject({ code: 'NOT_FOUND' });
    expect(missing.json?.details ?? {}).toEqual({});

    const other = await chatId();
    const foreign = await post(other, { content: '接着说', retry_of: interrupted?.id });
    expect(foreign.res.status).toBe(404);
    expect(foreign.json?.code).toBe('NOT_FOUND');
    expect(mockChat.state.messages.filter((m) => m.conversation_id === other)).toHaveLength(0);
  });

  it('retry_of 不是 uuid 时 400 must_be_uuid，不写消息', async () => {
    const id = await chatId();
    const bad = await post(id, { content: '坏 id', retry_of: 'not-a-uuid' });
    expect(bad.res.status).toBe(400);
    expect(bad.json).toEqual({
      code: 'VALIDATION_ERROR',
      message: 'VALIDATION_ERROR',
      details: { field: 'retry_of', reason: 'must_be_uuid' },
      request_id: 'mock',
    });
    expect(mockChat.state.messages).toHaveLength(0);
    expect(mockChat.state.qaUsed).toBe(0);
  });

  it('file_ids 非数组、超过 5 个、非 uuid 分别 400', async () => {
    const id = await chatId();
    const notArray = await post(id, { content: '看文件', file_ids: 'nope' });
    expect(notArray.res.status).toBe(400);
    expect(notArray.json?.details).toEqual({ field: 'file_ids', reason: 'must_be_array' });

    const five = [1, 2, 3, 4, 5].map((n) => `55555555-5555-4555-8555-55555555555${n}`);
    const six = await post(id, {
      content: '看六个文件',
      file_ids: [...five, '55555555-5555-4555-8555-555555555556'],
    });
    expect(six.res.status).toBe(400);
    expect(six.json).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { field: 'file_ids', reason: 'max_items_5' },
    });

    const badItem = await post(id, { content: '看文件', file_ids: ['nope'] });
    expect(badItem.res.status).toBe(400);
    expect(badItem.json?.details).toEqual({ field: 'file_ids[0]', reason: 'must_be_uuid' });
    expect(mockChat.state.messages).toHaveLength(0);
    expect(mockChat.state.qaUsed).toBe(0);
  });

  it('附件未登记或已删 404，未解析完 409，已解析和重复 id 仍可发送', async () => {
    const id = await chatId();
    const missingId = '55555555-5555-4555-8555-555555555571';
    const missing = await post(id, { content: '看他人文件', file_ids: [missingId] });
    expect(missing.res.status).toBe(404);
    expect(missing.json?.code).toBe('NOT_FOUND');

    const deletedId = '33333333-3333-4333-8333-333333333332';
    mockChat.putFile(deletedId, { parse_status: 'done', file_deleted_at: '2026-10-28T00:00:00Z' });
    const deleted = await post(id, { content: '看文件', file_ids: [deletedId] });
    expect(deleted.res.status).toBe(404);
    expect(deleted.json?.code).toBe('NOT_FOUND');

    const pendingId = '33333333-3333-4333-8333-333333333331';
    mockChat.putFile(pendingId, { parse_status: 'pending' });
    const pending = await post(id, { content: '看文件', file_ids: [pendingId] });
    expect(pending.res.status).toBe(409);
    expect(pending.json).toMatchObject({ code: 'STATE_CONFLICT' });
    expect(pending.json?.details).toEqual({ reason: 'file_not_ready', file_id: pendingId });
    expect(mockChat.state.messages).toHaveLength(0);
    expect(mockChat.state.qaUsed).toBe(0);

    const ready = [1, 2, 3, 4, 5].map((n) => `66666666-6666-4666-8666-66666666666${n}`);
    for (const fid of ready) mockChat.putFile(fid, { parse_status: 'done' });
    const five = await post(id, { content: '看五个文件', file_ids: ready });
    expect(five.res.status).toBe(200);
    expect(five.text).toContain('event: done');
    expect(mockChat.state.lastSend?.file_ids).toEqual(ready);

    const a = '55555555-5555-4555-8555-555555555561';
    const b = '55555555-5555-4555-8555-555555555562';
    mockChat.putFile(a, { parse_status: 'done' });
    mockChat.putFile(b, { parse_status: 'done' });
    const dup = await post(id, { content: '看重复文件', file_ids: [a, a, b] });
    expect(dup.res.status).toBe(200);
    expect(dup.text).toContain('event: done');
    expect(mockChat.state.lastSend?.file_ids).toEqual([a, a, b]);
  });

  it('upstream 写成 failed 的回答仍可 retry_of', async () => {
    const id = await chatId();
    const up = await post(id, { content: '上游失败' }, { 'x-chat-scenario': 'upstream' });
    expect(up.res.status).toBe(200);
    const failed = assistant('failed');
    expect(failed?.id).toBeTruthy();
    const again = await post(id, { content: '再试上游', retry_of: failed?.id });
    expect(again.res.status).toBe(200);
    expect(again.text).toContain('event: done');
    expect(mockChat.state.lastSend?.retry_of).toBe(failed?.id);
  });
});
