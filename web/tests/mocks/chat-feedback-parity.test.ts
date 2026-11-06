/** T60-02：PUT feedback 与 messages.ts setFeedback 的状态码和 details 对齐。不改聊天组件。 */
import { describe, expect, it } from 'vitest';
import { mockChat } from '@/mocks/fe-b-chat';

const MSG = '20000000-0000-4000-8000-0000000000a1';
const MISSING = '99999999-9999-4999-8999-999999999999';

interface ErrBody {
  code?: string;
  message?: string;
  details?: Record<string, unknown>;
  request_id?: string;
}

function seed(feedback: 'up' | 'down' | null = null) {
  mockChat.state.messages.push({
    id: MSG,
    conversation_id: '20000000-0000-4000-8000-0000000000b1',
    role: 'assistant',
    content: '夹具回答',
    citations: [],
    no_kb_hit: false,
    card_type: null,
    card_payload: null,
    feedback,
    status: 'ok',
    created_at: '2026-11-06T00:00:00.000Z',
  });
}

function stored() {
  return mockChat.state.messages.find((m) => m.id === MSG)?.feedback;
}

async function put(id: string, body: string) {
  const res = await fetch(`http://localhost/api/v1/messages/${id}/feedback`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body,
  });
  const text = await res.text();
  const json: ErrBody | null = text ? (JSON.parse(text) as ErrBody) : null;
  return { res, text, json };
}

function expectInvalid(json: ErrBody | null, field: string, reason: string) {
  expect(json).toEqual({
    code: 'VALIDATION_ERROR',
    message: 'VALIDATION_ERROR',
    details: { field, reason },
    request_id: 'mock',
  });
}

describe('PUT /messages/:id/feedback 与服务端对齐', () => {
  it('缺 feedback 键 400 required，不改已有值', async () => {
    seed('up');
    const missing = await put(MSG, '{}');
    expect(missing.res.status).toBe(400);
    expectInvalid(missing.json, 'feedback', 'required');
    expect(stored()).toBe('up');

    const other = await put(MSG, JSON.stringify({ note: 'x' }));
    expect(other.res.status).toBe(400);
    expectInvalid(other.json, 'feedback', 'required');
    expect(stored()).toBe('up');
  });

  it('非 up/down/null 400 invalid_enum，不写入', async () => {
    seed('down');
    for (const feedback of ['bad', 'UP', '', 1, true]) {
      const res = await put(MSG, JSON.stringify({ feedback }));
      expect(res.res.status).toBe(400);
      expectInvalid(res.json, 'feedback', 'invalid_enum');
    }
    expect(stored()).toBe('down');
  });

  it('up、down、null 仍是 204，并写入', async () => {
    seed(null);
    const up = await put(MSG, JSON.stringify({ feedback: 'up' }));
    expect(up.res.status).toBe(204);
    expect(up.text).toBe('');
    expect(stored()).toBe('up');

    const down = await put(MSG, JSON.stringify({ feedback: 'down', extra: 1 }));
    expect(down.res.status).toBe(204);
    expect(down.text).toBe('');
    expect(stored()).toBe('down');

    const cleared = await put(MSG, JSON.stringify({ feedback: null }));
    expect(cleared.res.status).toBe(204);
    expect(cleared.text).toBe('');
    expect(stored()).toBeNull();
  });

  it('空正文、坏 JSON、非对象、非法 messageId 都是 400，先于查消息', async () => {
    seed('up');
    const empty = await put(MSG, '   ');
    expect(empty.res.status).toBe(400);
    expectInvalid(empty.json, 'body', 'required');

    const badJson = await put(MSG, '{');
    expect(badJson.res.status).toBe(400);
    expectInvalid(badJson.json, 'body', 'invalid_json');

    const arrayBody = await put(MSG, '[]');
    expect(arrayBody.res.status).toBe(400);
    expectInvalid(arrayBody.json, 'body', 'must_be_object');

    const nullBody = await put(MSG, 'null');
    expect(nullBody.res.status).toBe(400);
    expectInvalid(nullBody.json, 'body', 'must_be_object');

    const badId = await put('not-a-uuid', JSON.stringify({ feedback: 'up' }));
    expect(badId.res.status).toBe(400);
    expectInvalid(badId.json, 'messageId', 'must_be_uuid');

    const emptyOnBadId = await put('not-a-uuid', ' ');
    expect(emptyOnBadId.res.status).toBe(400);
    expectInvalid(emptyOnBadId.json, 'body', 'required');
    expect(stored()).toBe('up');
    expect(mockChat.state.messages).toHaveLength(1);
  });

  it('合法 body 但消息不存在是 404；缺键或非法枚举仍是 400', async () => {
    seed('up');
    const missing = await put(MISSING, JSON.stringify({ feedback: 'down' }));
    expect(missing.res.status).toBe(404);
    expect(missing.json).toEqual({
      code: 'NOT_FOUND',
      message: 'NOT_FOUND',
      details: {},
      request_id: 'mock',
    });

    const required = await put(MISSING, '{}');
    expect(required.res.status).toBe(400);
    expectInvalid(required.json, 'feedback', 'required');

    const bad = await put(MISSING, JSON.stringify({ feedback: 'bad' }));
    expect(bad.res.status).toBe(400);
    expectInvalid(bad.json, 'feedback', 'invalid_enum');
    expect(stored()).toBe('up');
  });
});
