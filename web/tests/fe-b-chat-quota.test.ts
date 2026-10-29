/** MSW：聊天 POST messages 的 qa_daily 429。不跑真实模型。 */
import { describe, expect, it } from 'vitest';
import { createConversation, QA_DAILY_LIMIT } from '@/lib/chat/api';
import { mockChat } from '@/mocks/fe-b-chat';
import { shanghaiQuotaDay } from '@/lib/shanghai-day';

/** 与 qaQuotaDetails 相同：上海当日的次日 0 点。 */
function nextShanghaiMidnight(now = new Date()): string {
  const day = shanghaiQuotaDay(now);
  return new Date(
    Date.parse(`${day}T00:00:00.000Z`) + 86_400_000 - 8 * 60 * 60 * 1000,
  ).toISOString();
}

function postMessages(id: string, headers: Record<string, string>) {
  return fetch(`http://localhost/api/v1/conversations/${id}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ content: '配额已经用完' }),
  });
}

async function expectQuotaDenied(res: Response) {
  expect(res.status).toBe(429);
  expect(res.headers.get('content-type') ?? '').not.toContain('text/event-stream');
  const body = (await res.json()) as {
    code?: string;
    details?: Record<string, unknown>;
  };
  expect(body.code).toBe('QUOTA_EXCEEDED');
  expect(body.details).toEqual({
    key: 'qa_daily',
    limit: QA_DAILY_LIMIT,
    remaining: 0,
    reset_at: nextShanghaiMidnight(),
  });
  expect(mockChat.state.messages).toHaveLength(0);
  expect(mockChat.state.qaUsed).toBe(QA_DAILY_LIMIT);
}

describe('fe-b-chat qa_daily 429', () => {
  it('x-mock-scenario quota_exhausted 返回 429，不写消息，GET /quota remaining 为 0', async () => {
    const c = await createConversation({ type: 'chat' });
    const res = await postMessages(c.id!, { 'x-mock-scenario': 'quota_exhausted' });
    await expectQuotaDenied(res);
    const quota = await fetch('http://localhost/api/v1/quota');
    expect(quota.ok).toBe(true);
    const body = (await quota.json()) as {
      items?: { key?: string; used?: number; remaining?: number; limit?: number }[];
    };
    expect(body.items?.find((item) => item.key === 'qa_daily')).toMatchObject({
      used: QA_DAILY_LIMIT,
      remaining: 0,
      limit: QA_DAILY_LIMIT,
    });
  });

  it('x-chat-used 50 返回同样的 429 体，不写消息', async () => {
    const c = await createConversation({ type: 'chat' });
    const res = await postMessages(c.id!, { 'x-chat-used': '50' });
    await expectQuotaDenied(res);
  });

  it('其他 x-mock-scenario（circuit_open）在 messages 上仍放行', async () => {
    const c = await createConversation({ type: 'chat' });
    const res = await postMessages(c.id!, { 'x-mock-scenario': 'circuit_open' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type') ?? '').toContain('text/event-stream');
    const raw = await res.text();
    expect(raw).toContain('event: done');
    expect(raw).not.toContain('QUOTA_EXCEEDED');
    expect(mockChat.state.messages).toHaveLength(0);
    expect(mockChat.state.qaUsed).toBe(0);
  });
});
