import { describe, expect, it } from 'vitest';
import { MockEmbedder } from '@/server/kb/embed';
import { GatewayChatLlm } from '@/server/kb/llm-gateway';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { createConversation } from '@/server/kb/services/conversations';
import { sendMessage } from '@/server/kb/services/messages';
import { ConfigProvider, StaticConfigSource } from '@/server/llm/config';
import { LLMGateway } from '@/server/llm/gateway';
import { InMemoryLogWriter, type LlmCallLogRow } from '@/server/llm/log';
import { MockProvider } from '@/server/llm/providers';
import { UID, memCtx } from './helpers';

const DAY = '2026-10-28';

function wire(provider: MockProvider, cfg: Record<string, unknown> = {}) {
  const log = new InMemoryLogWriter();
  const gw = new LLMGateway({
    provider,
    config: new ConfigProvider(new StaticConfigSource(cfg), 0),
    log,
    env: {},
    sleep: async () => {},
    timeoutMsOverride: 1_000,
  });
  return { llm: new GatewayChatLlm(gw), log };
}

function qaCell(repo: MemoryRepo) {
  const row = repo.usage.get(`${UID}:${DAY}`)?.find((item) => item.key === 'qa_daily');
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}

function eventsOf(text: string) {
  return [...text.matchAll(/event: (.*)\ndata: (.*)/g)].map((match) => ({
    event: match[1],
    data: JSON.parse(match[2] ?? '{}') as Record<string, unknown>,
  }));
}

async function openChat(provider: MockProvider, cfg: Record<string, unknown> = {}) {
  const repo = new MemoryRepo();
  const { llm, log } = wire(provider, cfg);
  const ctx = memCtx(repo, UID, new MockEmbedder(), llm);
  const conv = await createConversation(ctx, { type: 'chat', use_kb: false });
  return { repo, log, ctx, conv };
}

function countedChat(rows: LlmCallLogRow[]) {
  return rows.filter((row) => row.scene === 'chat' && row.counted);
}

describe('chat llm_call_log.counted', () => {
  it('回答成功扣 1 次，该行 counted 为 true；失败不扣，counted 仍为 false', async () => {
    const ok = await openChat(new MockProvider({ reply: () => '可以先做最重要的一件事。' }));
    const res = await sendMessage(ok.ctx, ok.conv.id, { content: '今天怎么安排' });
    expect(res.status).toBe(200);
    const ev = eventsOf(await res.text());
    expect(ev.at(-1)).toMatchObject({ event: 'done', data: { quota_remaining: 49 } });
    expect(qaCell(ok.repo)).toEqual({ used: 1, reserved: 0 });
    expect(ok.repo.messages.filter((row) => row.conversation_id === ok.conv.id)).toMatchObject([
      { role: 'user', status: 'ok' },
      { role: 'assistant', status: 'ok', content: '可以先做最重要的一件事。' },
    ]);
    expect(countedChat(ok.log.rows)).toHaveLength(1);
    expect(countedChat(ok.log.rows)[0]).toMatchObject({
      scene: 'chat',
      ok: true,
      counted: true,
      user_id: UID,
      error: null,
    });
    const again = await ok.ctx.repo.getQuotaUsage(UID, DAY);
    expect(again.find((row) => row.key === 'qa_daily')).toMatchObject({ used: 1, reserved: 0 });

    const bad = await openChat(new MockProvider({ faults: ['5xx'] }), { llm_max_retries: 0 });
    await expect(
      sendMessage(bad.ctx, bad.conv.id, { content: '今天怎么安排' }),
    ).rejects.toMatchObject({ code: 'AI_UPSTREAM_ERROR' });
    expect(qaCell(bad.repo)).toEqual({ used: 0, reserved: 0 });
    expect(bad.log.rows.length).toBeGreaterThan(0);
    expect(bad.log.rows.every((row) => row.ok === false && row.counted === false)).toBe(true);
    // PR-2: 用户消息在模型调用前入库；失败仍不结算、不写 counted。
    expect(bad.repo.messages).toMatchObject([{ role: 'user', status: 'ok', content: '今天怎么安排' }]);
    expect(bad.repo.messages.some((row) => row.role === 'assistant')).toBe(false);
    const reread = await bad.ctx.repo.getQuotaUsage(UID, DAY);
    expect(reread.find((row) => row.key === 'qa_daily')).toMatchObject({ used: 0, reserved: 0 });
  });
});
