import { describe, expect, it } from 'vitest';
import { MockEmbedder } from '@/server/kb/embed';
import { MockLlm, type LlmCitationIn } from '@/server/kb/llm';
import { MemoryRepo } from '@/server/kb/repo/memory';
import type { SearchHitRow } from '@/server/kb/repo/types';
import { createConversation } from '@/server/kb/services/conversations';
import { createEntry } from '@/server/kb/services/entries';
import { sendMessage } from '@/server/kb/services/messages';
import { createCategory, createSpace } from '@/server/kb/services/spaces';
import { UID, memCtx } from './helpers';

/**
 * AC-08-6 (a)(b)(c). acceptCitations 未导出，断言走 sendMessage。
 * (a) 引用必须在本次可引用 Top5 内，越界则整组丢弃。
 * (b) 正文 [n] 必须与引用 1..N 对齐，对不齐则整组丢弃。
 * (c) 混合分 <0.35 且向量分 <0.45 的命中不可引用。
 * MockLlm.deltas 是正文，MockLlm.citations 是模型引用。
 * 片段不在原文、范围外、草稿仍在 routes-messages.test.ts，这里不改。
 */

const HYBRID_MIN = 0.35;
const VECTOR_MIN = 0.45;

function harness() {
  const repo = new MemoryRepo();
  const embedder = new MockEmbedder();
  const llm = new MockLlm();
  const ctx = memCtx(repo, UID, embedder, llm);
  let n = 0;
  async function seed(title: string, content_md = '') {
    n += 1;
    const sp = await createSpace(ctx, { name: `空间${n}` });
    const cat = await createCategory(ctx, sp.id, { name: '分类' });
    const entry = await createEntry(ctx, {
      title,
      category_id: cat.id,
      status: 'active',
      content_md,
    });
    return entry as { id: string; title: string };
  }
  async function hits(query: string): Promise<SearchHitRow[]> {
    const [vec] = await embedder.embed([query], 'embedding');
    const found = await repo.searchEntries(UID, {
      query,
      mode: 'hybrid',
      sort: 'relevance',
      offset: 0,
      limit: 5,
      query_vec: vec ?? null,
      model: embedder.model,
    });
    return found.hits;
  }
  async function ask(query: string) {
    const conv = await createConversation(ctx, { type: 'qa', use_kb: true });
    const res = await sendMessage(ctx, conv.id, { content: query });
    expect(res.status).toBe(200);
    const text = await res.text();
    const events = text
      .split('\n\n')
      .filter((block) => block.trim())
      .map((block) => {
        const event = block
          .split('\n')
          .find((line) => line.startsWith('event: '))
          ?.slice('event: '.length);
        const raw = block
          .split('\n')
          .find((line) => line.startsWith('data: '))
          ?.slice('data: '.length);
        return { event, data: raw ? (JSON.parse(raw) as Record<string, unknown>) : {} };
      });
    const assistant = repo.messages.find((m) => m.role === 'assistant');
    return { events, assistant };
  }
  return { llm, seed, hits, ask };
}

type Asked = Awaited<ReturnType<ReturnType<typeof harness>['ask']>>;

/** 降级：不发 citations，引用清空，no_kb_hit=true，正文保留，status 仍是 ok。 */
function expectDegrade(got: Asked, body: string) {
  expect(got.events.map((e) => e.event)).toEqual(['delta', 'done']);
  expect(got.events.some((e) => e.event === 'citations')).toBe(false);
  expect(got.events.at(-1)?.data).toMatchObject({ no_kb_hit: true });
  expect(got.assistant).toMatchObject({
    content: body,
    citations: [],
    no_kb_hit: true,
    status: 'ok',
  });
}

function idsOf(rows: SearchHitRow[]) {
  return rows.map((h) => h.entry_id);
}

describe('AC-08-6 引用 (a)(b)(c)', () => {
  const outsideTop5 = [
    {
      name: '只引用知识库中存在但不在本次 Top5 的条目',
      mix: false,
      rankedSixth: false,
    },
    {
      name: '同题第 6 条不在本次 Top5',
      mix: false,
      rankedSixth: true,
    },
    {
      name: 'Top5 内一条与 Top5 外一条同组',
      mix: true,
      rankedSixth: false,
    },
  ] as const;

  it.each(outsideTop5)('AC-08-6(a): $name，整组仍被接受', async (c) => {
    const h = harness();
    let query = '';
    let citations: LlmCitationIn[] = [];
    let body = '';
    if (c.rankedSixth) {
      const made: string[] = [];
      for (let i = 0; i < 6; i++) made.push((await h.seed('同题')).id);
      query = '同题';
      const found = await h.hits(query);
      const outsider = made[0]!;
      const insider = made[5]!;
      expect(found).toHaveLength(5);
      expect(idsOf(found)).not.toContain(outsider);
      expect(idsOf(found)).toContain(insider);
      expect(found.every((hit) => hit.score >= HYBRID_MIN && hit.vec_score >= VECTOR_MIN)).toBe(
        true,
      );
      citations = [{ entry_id: outsider, snippet: '同题' }];
      body = '依据[1]。';
    } else {
      const insider = await h.seed('检索词甲');
      const outsider = await h.seed('局外笔记', '只有这篇里有的片段xyz');
      query = '检索词甲';
      const found = await h.hits(query);
      expect(idsOf(found)).toContain(insider.id);
      expect(idsOf(found)).not.toContain(outsider.id);
      expect(found.every((hit) => hit.score >= HYBRID_MIN && hit.vec_score >= VECTOR_MIN)).toBe(
        true,
      );
      citations = c.mix
        ? [
            { entry_id: insider.id, snippet: '检索词甲' },
            { entry_id: outsider.id, snippet: '只有这篇里有的片段xyz' },
          ]
        : [{ entry_id: outsider.id, snippet: '只有这篇里有的片段xyz' }];
      body = c.mix ? '甲[1]乙[2]。' : '甲[1]。';
    }
    h.llm.deltas = [body];
    h.llm.citations = citations;
    expectDegrade(await h.ask(query), body);
  });

  const markerCases = [
    { name: '正文 [0] 越界', body: '见[0]。', two: false },
    { name: '正文 [2] 大于引用条数', body: '见[2]。', two: false },
    { name: '正文没有 [n] 但仍返回 citations', body: '这段没有编号。', two: false },
    { name: '两条引用但正文只出现 [1]', body: '只标了[1]。', two: true },
  ] as const;

  it.each(markerCases)('AC-08-6(b): $name，仍返回引用', async (c) => {
    const h = harness();
    const first = await h.seed('编号');
    const second = c.two ? await h.seed('编号') : null;
    const query = '编号';
    const found = await h.hits(query);
    expect(idsOf(found)).toContain(first.id);
    if (second) expect(idsOf(found)).toContain(second.id);
    expect(found.every((hit) => hit.score >= HYBRID_MIN && hit.vec_score >= VECTOR_MIN)).toBe(true);
    h.llm.deltas = [c.body];
    h.llm.citations = second
      ? [
          { entry_id: first.id, snippet: '编号' },
          { entry_id: second.id, snippet: '编号' },
        ]
      : [{ entry_id: first.id, snippet: '编号' }];
    expectDegrade(await h.ask(query), c.body);
  });

  const emptyRetrieve = [
    { name: '知识库没有条目', title: null },
    { name: '知识库有条目但本次问句未命中', title: '笔记乙' },
  ] as const;

  it.each(emptyRetrieve)(
    'AC-08-6(c): $name，citations 为空且 no_kb_hit=true',
    async ({ title }) => {
      const h = harness();
      if (title) await h.seed(title, '无关正文');
      const query = '完全对不上的问句zzzz';
      expect(await h.hits(query)).toEqual([]);
      const body = '没有命中。';
      h.llm.deltas = [body];
      expectDegrade(await h.ask(query), body);
    },
  );

  it('AC-08-6(c): 混合分 <0.35 且向量分 <0.45 时 citations 仍非空', async () => {
    const h = harness();
    const entry = await h.seed('长笔记', `标记词${'补'.repeat(400)}`);
    const query = '标记词';
    const found = await h.hits(query);
    expect(idsOf(found)).toEqual([entry.id]);
    expect(found[0]!.score).toBeLessThan(HYBRID_MIN);
    expect(found[0]!.vec_score).toBeLessThan(VECTOR_MIN);
    const body = '低分[1]。';
    h.llm.deltas = [body];
    expectDegrade(await h.ask(query), body);
  });
});
