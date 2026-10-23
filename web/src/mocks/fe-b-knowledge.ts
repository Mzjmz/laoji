/**
 * FE-3 有状态 MSW mock：空间 / 分类 / 条目（version 乐观锁、excerpt）/ 文件 / 整理（同步 + duplicates）/ 检索。
 * 只用于本线开发与测试；接入总入口需 FE-A 在 mocks/index.ts 前置合并 knowledgeHandlers 并 registerMockReset(mockKnowledge.reset)。
 * LLM 一律 mock：整理结果是按段落切分的假数据。
 */
import { http, HttpResponse, type HttpHandler } from 'msw';
import { MOCK_BASE, err } from './handlers';
import type { Category, Entry, EntryInput, OrganizeResult, Space } from '@/lib/knowledge/api';

const p = (path: string) => MOCK_BASE + path;
/** 带 FE-A 场景（?mock= / x-mock-scenario）或请求体不合本 mock 口径时返回 undefined，交给 FE-A 通用 handler */
const fallThrough = (r: Request) =>
  !!r.headers.get('x-mock-scenario') || new URL(r.url).searchParams.has('mock');
async function jsonOr<T>(r: Request, ok: (b: T) => boolean): Promise<T | undefined> {
  if (fallThrough(r)) return undefined;
  try {
    const b = (await r.clone().json()) as T;
    return b && ok(b) ? b : undefined;
  } catch {
    return undefined;
  }
}
export const SPACE_MAX = 20;
export const CATEGORY_MAX = 50;
export const ORGANIZE_DAILY = 30;

let seq = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
const iso = () => new Date().toISOString();
/** 与服务端口径一致：去 Markdown 后取前 120 字 */
export const toExcerpt = (md = '') =>
  md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`~\-[\]()!|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);

interface State {
  spaces: Space[];
  categories: Category[];
  entries: (Entry & { deleted?: boolean })[];
  organizeUsed: number;
  tasks: Map<string, OrganizeResult>;
}
const st: State = { spaces: [], categories: [], entries: [], organizeUsed: 0, tasks: new Map() };

const listItem = (e: Entry): Entry => {
  const rest = { ...e };
  delete rest.content_md;
  return rest;
};

function seed() {
  seq = 0;
  st.spaces = [];
  st.categories = [];
  st.entries = [];
  st.organizeUsed = 0;
  st.tasks.clear();
  const sp: Space = {
    id: uuid(),
    name: '数据开发',
    type: 'role',
    role_key: 'data_dev',
    description: null,
    icon: null,
    is_system: false,
    entry_count: 0,
    updated_at: iso(),
  };
  st.spaces.push(sp);
  for (const [i, name] of ['数据建模', 'OLAP（ClickHouse）'].entries())
    st.categories.push({
      id: uuid(),
      space_id: sp.id,
      parent_id: null,
      name,
      sort: i,
      entry_count: 0,
    });
  addEntry({
    space_id: sp.id,
    category_id: st.categories[0]!.id,
    title: '星型模型和雪花模型的区别',
    content_md: '## 星型模型\n维度表不再拆分，查询 join 少。\n\n## 雪花模型\n维度表规范化。',
    tags: ['建模'],
    difficulty: 'mid',
    status: 'active',
    source_type: 'manual',
  });
}

function addEntry(input: EntryInput): Entry {
  const e: Entry = {
    ...input,
    id: uuid(),
    status: input.status ?? 'draft',
    embedding_status: 'pending',
    version: 1,
    excerpt: toExcerpt(input.content_md),
    created_at: iso(),
    updated_at: iso(),
  };
  st.entries.push(e);
  recount();
  return e;
}

function recount() {
  const alive = st.entries.filter((e) => !e.deleted);
  for (const s of st.spaces) s.entry_count = alive.filter((e) => e.space_id === s.id).length;
  for (const c of st.categories) c.entry_count = alive.filter((e) => e.category_id === c.id).length;
}

const findEntry = (id: string) => st.entries.find((e) => e.id === id && !e.deleted);

export const mockKnowledge = {
  reset: seed,
  state: st,
  /** 模拟「别处改过」：服务端 version +1 */
  bumpVersion(id: string) {
    const e = findEntry(id);
    if (e) e.version = (e.version ?? 1) + 1;
  },
};
seed();

export const knowledgeHandlers: HttpHandler[] = [
  // ---- spaces ----
  http.get(p('/spaces'), () => HttpResponse.json(st.spaces)),
  http.post(p('/spaces'), async ({ request }) => {
    const b = (await request.json()) as {
      name?: string;
      type?: 'role' | 'custom';
      description?: string;
    };
    const name = (b.name ?? '').trim();
    if (!name || name.length > 20) return err(400, 'VALIDATION_ERROR', { field: 'name' });
    if (st.spaces.length >= SPACE_MAX)
      return err(409, 'LIMIT_EXCEEDED', { resource: 'space', limit: SPACE_MAX });
    if (st.spaces.some((s) => s.name === name)) return err(409, 'CONFLICT_NAME_EXISTS');
    const s: Space = {
      id: uuid(),
      name,
      type: b.type ?? 'custom',
      role_key: null,
      description: b.description ?? null,
      icon: null,
      is_system: false,
      entry_count: 0,
      updated_at: iso(),
    };
    st.spaces.push(s);
    return HttpResponse.json(s, { status: 201 });
  }),
  http.patch(p('/spaces/:spaceId'), async ({ params, request }) => {
    const s = st.spaces.find((x) => x.id === params.spaceId);
    if (!s) return err(404, 'NOT_FOUND');
    const b = (await request.json()) as { name: string };
    const name = b.name.trim();
    if (st.spaces.some((x) => x.name === name && x.id !== s.id))
      return err(409, 'CONFLICT_NAME_EXISTS');
    Object.assign(s, { name, updated_at: iso() });
    return HttpResponse.json(s);
  }),
  http.delete(p('/spaces/:spaceId'), async ({ params, request }) => {
    const s = st.spaces.find((x) => x.id === params.spaceId);
    if (!s) return err(404, 'NOT_FOUND');
    if (s.is_system) return err(403, 'FORBIDDEN');
    const b = (await request.json()) as { confirm_name?: string };
    if (b.confirm_name !== s.name) return err(400, 'VALIDATION_ERROR', { field: 'confirm_name' });
    st.spaces = st.spaces.filter((x) => x !== s);
    st.entries.forEach((e) => e.space_id === s.id && (e.deleted = true));
    return new HttpResponse(null, { status: 204 });
  }),
  // ---- categories ----
  http.get(p('/spaces/:spaceId/categories'), ({ params }) =>
    HttpResponse.json(
      st.categories.filter((c) => c.space_id === params.spaceId).sort((a, b) => a.sort! - b.sort!),
    ),
  ),
  http.post(p('/spaces/:spaceId/categories'), async ({ params, request }) => {
    const { name } = (await request.json()) as { name: string };
    const mine = st.categories.filter((c) => c.space_id === params.spaceId);
    if (mine.length >= CATEGORY_MAX)
      return err(409, 'LIMIT_EXCEEDED', { resource: 'category', limit: CATEGORY_MAX });
    if (mine.some((c) => c.name === name)) return err(409, 'CONFLICT_NAME_EXISTS');
    const c: Category = {
      id: uuid(),
      space_id: params.spaceId as string,
      parent_id: null,
      name,
      sort: mine.length,
      entry_count: 0,
    };
    st.categories.push(c);
    return HttpResponse.json(c, { status: 201 });
  }),
  http.put(p('/spaces/:spaceId/categories/order'), async ({ request }) => {
    const b = await jsonOr<{ category_ids: string[] }>(request, (x) =>
      Array.isArray(x.category_ids),
    );
    if (!b) return;
    const { category_ids } = b;
    category_ids.forEach((id, i) => {
      const c = st.categories.find((x) => x.id === id);
      if (c) c.sort = i;
    });
    return new HttpResponse(null, { status: 204 });
  }),
  http.patch(p('/categories/:categoryId'), async ({ params, request }) => {
    const c = st.categories.find((x) => x.id === params.categoryId);
    if (!c) return err(404, 'NOT_FOUND');
    const { name } = (await request.json()) as { name: string };
    if (st.categories.some((x) => x.space_id === c.space_id && x.name === name && x.id !== c.id))
      return err(409, 'CONFLICT_NAME_EXISTS');
    c.name = name;
    return HttpResponse.json(c);
  }),
  http.delete(p('/categories/:categoryId'), async ({ params, request }) => {
    const c = st.categories.find((x) => x.id === params.categoryId);
    if (!c) return err(404, 'NOT_FOUND');
    const text = await request.text();
    const b = (text ? JSON.parse(text) : {}) as { mode?: string; target_category_id?: string };
    const inside = st.entries.filter((e) => e.category_id === c.id && !e.deleted);
    if (inside.length && !b.mode)
      return err(409, 'STATE_CONFLICT', { reason: 'mode_required', entry_count: inside.length });
    if (b.mode === 'move') {
      if (!b.target_category_id)
        return err(400, 'VALIDATION_ERROR', { field: 'target_category_id' });
      inside.forEach((e) => (e.category_id = b.target_category_id));
    } else inside.forEach((e) => (e.deleted = true));
    st.categories = st.categories.filter((x) => x !== c);
    recount();
    return new HttpResponse(null, { status: 204 });
  }),
  // ---- entries ----
  http.get(p('/entries'), ({ request }) => {
    const q = new URL(request.url).searchParams;
    let items = st.entries.filter((e) => !e.deleted);
    const eq = (k: 'space_id' | 'category_id' | 'difficulty' | 'status') => {
      const v = q.get(k);
      if (v) items = items.filter((e) => e[k] === v);
    };
    (['space_id', 'category_id', 'difficulty', 'status'] as const).forEach(eq);
    const tag = q.get('tag');
    if (tag) items = items.filter((e) => e.tags?.includes(tag));
    const sort = q.get('sort') ?? 'updated_desc';
    items = [...items].sort((a, b) =>
      sort === 'title_asc'
        ? (a.title ?? '').localeCompare(b.title ?? '')
        : (sort === 'created_desc' ? b.created_at! : b.updated_at!).localeCompare(
            sort === 'created_desc' ? a.created_at! : a.updated_at!,
          ),
    );
    const limit = Number(q.get('limit') ?? 20);
    const start = Number(q.get('cursor') ?? 0);
    const page = items.slice(start, start + limit);
    const next = start + limit < items.length ? String(start + limit) : null;
    return HttpResponse.json({ items: page.map(listItem), next_cursor: next });
  }),
  http.post(p('/entries'), async ({ request }) => {
    const b = (await request.json()) as EntryInput;
    if (!b.title?.trim()) return err(400, 'VALIDATION_ERROR', { field: 'title' });
    if (!b.space_id || !st.spaces.some((s) => s.id === b.space_id))
      return err(400, 'VALIDATION_ERROR', { field: 'space_id' });
    return HttpResponse.json(addEntry(b), { status: 201 });
  }),
  http.get(p('/entries/:entryId'), ({ params }) => {
    const e = findEntry(params.entryId as string);
    return e ? HttpResponse.json(e) : err(404, 'NOT_FOUND');
  }),
  http.patch(p('/entries/:entryId'), async ({ params, request }) => {
    const e = findEntry(params.entryId as string);
    if (!e) return err(404, 'NOT_FOUND');
    const { version, ...patch } = (await request.json()) as EntryInput & { version: number };
    if (version !== e.version)
      return err(409, 'STATE_CONFLICT', { reason: 'version_conflict', current_version: e.version });
    Object.assign(e, patch, {
      version: e.version! + 1,
      excerpt: toExcerpt(patch.content_md ?? e.content_md),
      updated_at: iso(),
    });
    recount();
    return HttpResponse.json(e);
  }),
  http.delete(p('/entries/:entryId'), ({ params }) => {
    const e = findEntry(params.entryId as string);
    if (!e) return err(404, 'NOT_FOUND');
    e.deleted = true;
    recount();
    return new HttpResponse(null, { status: 204 });
  }),
];
