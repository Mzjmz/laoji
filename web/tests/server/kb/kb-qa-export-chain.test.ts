/**
 * Q29-04 知识库 → 问答 → 导出。只调用路由处理函数。
 * MockEmbedder 写向量。setExportPorts 注入内存导出端口。
 * 断链时改 it.fails，标题写 DEFECT，不改产品代码。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearRateLimitMemory } from '@/server/http/rate-limit';
import { setServiceClient, type ServiceRpcClient } from '@/server/db/supabase';
import { setDeps } from '@/server/kb/context';
import { MockEmbedder } from '@/server/kb/embed';
import { MockLlm } from '@/server/kb/llm';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { setExportPorts } from '@/server/export/runtime';
import { OTHER, UID, clock, memCtx } from './helpers';
import { call } from './route-helpers';
import { memoryPorts } from '../export/fakes';
import { unzip } from '../export/unzip';

const bag = vi.hoisted(() => ({ pending: [] as Array<() => Promise<void>> }));
vi.mock('next/server', () => ({
  after: (task: () => Promise<void> | void) => {
    bag.pending.push(async () => {
      await task();
    });
  },
}));

import * as convR from '@/app/api/v1/conversations/route';
import * as oneR from '@/app/api/v1/conversations/[conversationId]/route';
import * as msgR from '@/app/api/v1/conversations/[conversationId]/messages/route';
import * as entR from '@/app/api/v1/entries/[entryId]/route';
import * as entsR from '@/app/api/v1/entries/route';
import * as getEx from '@/app/api/v1/exports/[exportId]/route';
import * as postEx from '@/app/api/v1/exports/route';
import { GET as getQuota } from '@/app/api/v1/quota/route';
import * as catsR from '@/app/api/v1/spaces/[spaceId]/categories/route';
import * as spaceR from '@/app/api/v1/spaces/[spaceId]/route';
import * as spsR from '@/app/api/v1/spaces/route';

const A = 'tok-q29-a';
const B = 'tok-q29-b';
const SPACE = '数仓笔记甲';
const CATEGORY = '口径分类甲';
const CITED = '数据倾斜排查';
const OTHER_TITLE = '调度备忘乙';
const OTHER_BODY = '调度时间与队列无关正文';

type Citation = { entry_id: string; title: string; snippet: string };
type SseEvent = { event?: string; data: Record<string, unknown> };
type Handler = (
  req: Request,
  ctx: { params: Promise<Record<string, string>> },
) => Promise<Response>;
type P = Record<string, string>;

const postSpace = spsR.POST as Handler;
const getSpaces = spsR.GET as Handler;
const delSpace = spaceR.DELETE as Handler;
const postCat = catsR.POST as Handler;
const getCats = catsR.GET as Handler;
const postEnt = entsR.POST as Handler;
const getEnts = entsR.GET as Handler;
const getEnt = entR.GET as Handler;
const postConv = convR.POST as Handler;
const getConv = oneR.GET as Handler;
const postMsg = msgR.POST as Handler;
const postExport = postEx.POST as Handler;
const getExport = getEx.GET as Handler;
const quotaGet = getQuota as Handler;

const rateHits = new Map<string, number>();
const serviceRpc: ServiceRpcClient = {
  async rpc(fn, args) {
    if (fn !== 'rate_limit_hit') return { data: null, error: { message: fn } };
    const key = String(args.p_key);
    const count = (rateHits.get(key) ?? 0) + 1;
    rateHits.set(key, count);
    const ok = count <= Number(args.p_limit);
    return { data: { ok, retry_after: ok ? 0 : 1 }, error: null };
  },
};

let llm: MockLlm;
let embedder: MockEmbedder;
let repo: MemoryRepo;
let ports: ReturnType<typeof memoryPorts>;

const seen = {
  spaceId: '',
  entryIds: [] as string[],
  conversationId: '',
  exportId: '',
  downloadUrl: '',
  spaceAlive: true,
  probeExport: false,
};

function eventsOf(text: string): SseEvent[] {
  return text.split('\n\n').flatMap((block) => {
    if (!block.trim()) return [];
    const event = block.match(/^event: (.*)$/m)?.[1];
    const raw = block.match(/^data: (.*)$/m)?.[1];
    const data = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    return [{ event, data }];
  });
}

function systemPrompt(): string {
  return llm.lastReq?.messages.find((message) => message.role === 'system')?.content ?? '';
}

/** [n] 从 1 起，对应 citations 下标 n-1，且每条引用都在正文里出现。 */
function assertMarkerMap(answer: string, citations: Citation[]) {
  const marks = [...answer.matchAll(/\[(\d+)\]/g)].map((match) => Number(match[1]));
  expect(new Set(marks)).toEqual(new Set(citations.map((_, index) => index + 1)));
}

function go(
  handler: Handler,
  method: string,
  token: string,
  path: string,
  body?: unknown,
  params?: P,
) {
  return call(handler, method, { token, path, params: params ?? {}, body });
}

async function flush() {
  for (const task of bag.pending.splice(0)) await task();
}

async function qaUsed(token: string): Promise<number> {
  const res = await go(quotaGet, 'GET', token, '/api/v1/quota');
  expect(res.status).toBe(200);
  const items = (res.body?.items ?? []) as { key: string; used: number }[];
  const row = items.find((item) => item.key === 'qa_daily');
  if (!row) throw new Error('GET /quota missing qa_daily');
  return row.used;
}

async function createQa(token: string): Promise<string> {
  const body = { type: 'qa', use_kb: true };
  const res = await go(postConv, 'POST', token, '/', body);
  expect(res.status).toBe(201);
  return String(res.body?.id);
}

function ask(token: string, id: string, content: string) {
  return go(postMsg, 'POST', token, '/', { content }, { conversationId: id });
}

function dump(value: unknown): string {
  return JSON.stringify(value ?? {});
}

function hidden(value: unknown, bits: string[]) {
  const text = dump(value);
  for (const bit of bits) expect(text).not.toContain(bit);
}

async function expectUserB() {
  const id = seen.spaceId;
  const bits = [SPACE, CATEGORY, OTHER_TITLE, OTHER_BODY, id, ...seen.entryIds];
  if (seen.conversationId) bits.push(seen.conversationId);
  if (seen.exportId) bits.push(seen.exportId);
  if (seen.downloadUrl) bits.push(seen.downloadUrl);
  const spaces = await go(getSpaces, 'GET', B, '/api/v1/spaces');
  expect(spaces.status).toBe(200);
  hidden(spaces.body, bits);
  const catPath = `/api/v1/spaces/${id}/categories`;
  const cats = await go(getCats, 'GET', B, catPath, undefined, { spaceId: id });
  expect(cats.status).toBe(404);
  hidden(cats.body, [SPACE, CATEGORY]);
  const planted = await go(postCat, 'POST', B, catPath, { name: '旁路' }, { spaceId: id });
  expect(planted.status).toBe(404);
  const removed = await go(delSpace, 'DELETE', B, '/', { confirm_name: SPACE }, { spaceId: id });
  expect(removed.status).toBe(404);
  if (seen.spaceAlive) {
    const still = await go(getSpaces, 'GET', A, '/api/v1/spaces');
    expect(dump(still.body)).toContain(id);
  }
  const listed = await go(getEnts, 'GET', B, `/api/v1/entries?space_id=${id}`);
  expect(listed).toMatchObject({ status: 200, body: { items: [] } });
  for (const entryId of seen.entryIds) {
    const one = await go(getEnt, 'GET', B, '/', undefined, { entryId });
    expect(one.status).toBe(404);
    hidden(one.body, [CITED, OTHER_TITLE, OTHER_BODY, entryId]);
  }
  const cid = seen.conversationId;
  if (cid) {
    const conv = await go(getConv, 'GET', B, '/', undefined, { conversationId: cid });
    expect(conv.status).toBe(404);
    hidden(conv.body, [cid, CITED]);
    expect((await ask(B, cid, CITED)).status).toBe(404);
  }
  if (seen.exportId) {
    const exportId = seen.exportId;
    const exp = await go(getExport, 'GET', B, '/', undefined, { exportId });
    expect(exp.status).toBe(404);
    hidden(exp.body, ['storage.local', seen.downloadUrl || seen.exportId]);
  }
  if (!seen.probeExport) return;
  const stealSpace = await go(postExport, 'POST', B, '/', { scope: 'space', space_id: id });
  expect(stealSpace.status).toBe(404);
  const stealAll = await go(postExport, 'POST', B, '/api/v1/exports', { scope: 'all' });
  expect(stealAll).toMatchObject({ status: 422, body: { code: 'EXPORT_EMPTY' } });
  expect(ports.storage.objects.size).toBe(0);
}

describe('知识库 → 问答 → 导出跨路由', () => {
  beforeEach(() => {
    bag.pending.length = 0;
    clearRateLimitMemory();
    rateHits.clear();
    seen.spaceId = '';
    seen.entryIds = [];
    seen.conversationId = '';
    seen.exportId = '';
    seen.downloadUrl = '';
    seen.spaceAlive = true;
    seen.probeExport = false;
    setServiceClient(serviceRpc);
    repo = new MemoryRepo();
    embedder = new MockEmbedder();
    llm = new MockLlm();
    llm.deltas = ['根据你的笔记，', '可以这样理解[1]。'];
    memCtx(repo, UID, embedder, llm);
    memCtx(repo, OTHER, embedder, llm);
    setDeps({
      repo,
      clock,
      embedder,
      llm,
      tokens: {
        verify: async (token) => (token === A ? UID : token === B ? OTHER : null),
      },
      rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
    });
    ports = memoryPorts(async (userId) => (await repo.getQuotaLimits(userId)).export_daily ?? 0);
    setExportPorts(ports.ports);
  });

  afterEach(() => {
    setExportPorts(null);
    setServiceClient(null);
    setDeps(null);
    clearRateLimitMemory();
  });

  it('建两条条目后问答只引用本人一条且 [n] 对齐，qa_daily 扣 1 次，导出拿到链接，删空间后不再引用，用户 B 全程看不到', async () => {
    expect(await qaUsed(A)).toBe(0);
    expect(await qaUsed(B)).toBe(0);

    const space = await go(postSpace, 'POST', A, '/api/v1/spaces', { name: SPACE });
    expect(space.status).toBe(201);
    const id = String(space.body?.id);
    seen.spaceId = id;
    await expectUserB();

    const category = await go(postCat, 'POST', A, '/', { name: CATEGORY }, { spaceId: id });
    expect(category.status).toBe(201);
    const categoryId = String(category.body?.id);
    const entry = { category_id: categoryId, status: 'active' };
    const cited = await go(postEnt, 'POST', A, '/', { ...entry, title: CITED });
    const otherBody = { ...entry, title: OTHER_TITLE, content_md: OTHER_BODY };
    const other = await go(postEnt, 'POST', A, '/', otherBody);
    expect(cited.status).toBe(201);
    expect(other.status).toBe(201);
    expect(cited.body).toMatchObject({ title: CITED, embedding_status: 'done' });
    expect(other.body).toMatchObject({ title: OTHER_TITLE, embedding_status: 'done' });
    expect(embedder.calls).toBe(2);
    const citedId = String(cited.body?.id);
    const otherId = String(other.body?.id);
    seen.entryIds = [citedId, otherId];
    seen.probeExport = true;
    await expectUserB();
    seen.probeExport = false;

    const bConv = await createQa(B);
    const bAsk = await ask(B, bConv, CITED);
    expect(bAsk.status).toBe(200);
    expect(eventsOf(bAsk.text).some((event) => event.event === 'citations')).toBe(false);
    expect(systemPrompt()).not.toContain(citedId);
    expect(systemPrompt()).not.toContain(otherId);
    expect(await qaUsed(B)).toBe(1);
    expect(await qaUsed(A)).toBe(0);

    const cid = await createQa(A);
    seen.conversationId = cid;
    const asked = await ask(A, cid, CITED);
    expect(asked.status).toBe(200);
    const events = eventsOf(asked.text);
    expect(events.map((event) => event.event)).toEqual(['delta', 'delta', 'citations', 'done']);
    const citations = events.find((event) => event.event === 'citations')?.data
      .citations as Citation[];
    expect(citations).toEqual([{ entry_id: citedId, title: CITED, snippet: CITED }]);
    const answer = events
      .filter((event) => event.event === 'delta')
      .map((event) => String(event.data.text ?? ''))
      .join('');
    assertMarkerMap(answer, citations);
    expect(systemPrompt()).toContain(`${citedId}\t${CITED}`);
    expect(systemPrompt()).not.toContain(otherId);
    const detail = await go(getConv, 'GET', A, '/', undefined, { conversationId: cid });
    const saved = (detail.body?.messages as { role: string; citations: Citation[] }[]).find(
      (message) => message.role === 'assistant',
    );
    expect(saved?.citations).toEqual(citations);
    expect(await qaUsed(A)).toBe(1);
    await expectUserB();

    const exportBody = { scope: 'space', space_id: id };
    const created = await go(postExport, 'POST', A, '/', exportBody);
    expect(created).toMatchObject({ status: 202, body: { status: 'queued', download_url: null } });
    const exportId = String(created.body?.id);
    seen.exportId = exportId;
    await flush();
    const got = await go(getExport, 'GET', A, '/', undefined, { exportId });
    expect(got.body).toMatchObject({ status: 'succeeded' });
    seen.downloadUrl = String(got.body?.download_url);
    expect(seen.downloadUrl).toMatch(/^https:\/\/storage\.local\/exports\//);
    const zip = [...ports.storage.objects.values()][0];
    if (!zip) throw new Error('export zip missing');
    const packed = [...unzip(zip).values()].map((buf) => buf.toString('utf8')).join('\n');
    expect(packed).toContain(CITED);
    expect(packed).toContain(OTHER_TITLE);
    expect(packed).toContain(OTHER_BODY);
    expect(await qaUsed(A)).toBe(1);
    await expectUserB();

    const deleted = await go(delSpace, 'DELETE', A, '/', { confirm_name: SPACE }, { spaceId: id });
    expect(deleted.status).toBe(204);
    seen.spaceAlive = false;
    const gone = await go(getEnt, 'GET', A, '/', undefined, { entryId: citedId });
    expect(gone.status).toBe(404);
    const again = await ask(A, cid, CITED);
    expect(again.status).toBe(200);
    expect(eventsOf(again.text).some((event) => event.event === 'citations')).toBe(false);
    expect(systemPrompt()).not.toContain('CITE_CANDIDATES:');
    expect(systemPrompt()).not.toContain(citedId);
    expect(systemPrompt()).not.toContain(otherId);
    const after = await go(getConv, 'GET', A, '/', undefined, { conversationId: cid });
    const assistants = (after.body?.messages as { role: string; citations: Citation[] }[]).filter(
      (message) => message.role === 'assistant',
    );
    expect(assistants.at(-1)?.citations).toEqual([]);
    expect(await qaUsed(A)).toBe(2);
    await expectUserB();
  });
});
