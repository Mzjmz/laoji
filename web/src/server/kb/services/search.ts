import { invalid } from '@/server/http/respond';
import { asObject, int, oneOf, str, strArray, uuid, type Obj } from '@/server/http/validate';
import { maskPiiPlaceholders } from '@/server/resume/redact';
import type { Ctx } from '../context';
import type { Difficulty, EntryRow, SearchHitRow, SearchMode, SearchQuery } from '../repo/types';
import { toEntry } from './entries';

const MODES = ['hybrid', 'keyword', 'semantic'] as const;
const SORTS = ['relevance', 'updated'] as const;
const DIFF = ['junior', 'mid', 'senior'] as const;
const ESC: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function uuidArray(v: unknown, field: string): string[] {
  if (!Array.isArray(v)) throw invalid(field, 'must_be_array');
  if (v.length > 50) throw invalid(field, 'max_items_50');
  return v.map((x, i) => uuid(x, `${field}[${i}]`));
}

function parseSearch(b: Obj): Omit<SearchQuery, 'query_vec' | 'model'> {
  if (b.query === undefined) throw invalid('query', 'required');
  return {
    query: str(b.query, 'query', { min: 1, max: 200, trim: true }),
    mode: b.mode === undefined ? 'hybrid' : oneOf<SearchMode>(b.mode, 'mode', MODES),
    sort: b.sort === undefined ? 'relevance' : oneOf(b.sort, 'sort', SORTS),
    offset: b.offset === undefined ? 0 : int(b.offset, 'offset', { min: 0 }),
    limit: b.limit === undefined ? 20 : int(b.limit, 'limit', { min: 1, max: 20 }),
    space_ids: b.space_ids === undefined ? undefined : uuidArray(b.space_ids, 'space_ids'),
    category_ids:
      b.category_ids === undefined ? undefined : uuidArray(b.category_ids, 'category_ids'),
    tags: b.tags === undefined ? undefined : strArray(b.tags, 'tags', 20, 32),
    difficulty:
      b.difficulty === undefined ? undefined : oneOf<Difficulty>(b.difficulty, 'difficulty', DIFF),
  };
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ESC[c]);
}

/** 关键词片段：先 HTML 转义，再把命中包进 <mark>。 */
function highlightsOf(e: EntryRow, query: string): string[] {
  const src = [e.title, e.question ?? '', e.content_md ?? '', e.tags.join(' ')].join('\n');
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const hay = src.toLowerCase();
  const out: string[] = [];
  let from = 0;
  while (out.length < 3) {
    const i = hay.indexOf(needle, from);
    if (i < 0) break;
    const a = Math.max(0, i - 24);
    const b = Math.min(src.length, i + needle.length + 24);
    const pre = `${a > 0 ? '…' : ''}${esc(src.slice(a, i))}`;
    const mid = esc(src.slice(i, i + needle.length));
    const post = `${esc(src.slice(i + needle.length, b))}${b < src.length ? '…' : ''}`;
    out.push(`${pre}<mark>${mid}</mark>${post}`);
    from = i + needle.length;
  }
  return out;
}

function matchType(kw: number, vec: number): 'keyword' | 'semantic' | 'both' {
  if (kw > 0 && vec > 0) return 'both';
  return vec > 0 ? 'semantic' : 'keyword';
}

async function hydrate(
  ctx: Ctx,
  hits: SearchHitRow[],
  q: Omit<SearchQuery, 'query_vec' | 'model'>,
) {
  if (!hits.length) return [];
  const entries = await ctx.repo.getEntriesByIds(
    ctx.userId,
    hits.map((h) => h.entry_id),
  );
  const byId = new Map(entries.map((e) => [e.id, e]));
  const catIds = [...new Set(entries.map((e) => e.category_id))];
  // 一次列空间、一次按 id 查分类，不按命中逐条查。
  const [spaces, cats] = await Promise.all([
    ctx.repo.listSpaces(ctx.userId),
    ctx.repo.getCategoriesByIds(ctx.userId, catIds),
  ]);
  const spaceName = new Map(spaces.map((s) => [s.id, s.name]));
  const catName = new Map(cats.map((c) => [c.id, c.name]));
  return hits.flatMap((h) => {
    const e = byId.get(h.entry_id);
    // 0005 的 RPC 没有 tags / difficulty；这里再滤一次，memory 路径已经滤过所以不变。
    if (!e || e.status !== 'active') return [];
    if (q.space_ids?.length && !q.space_ids.includes(e.space_id)) return [];
    if (q.category_ids?.length && !q.category_ids.includes(e.category_id)) return [];
    if (q.tags?.length && !q.tags.every((t) => e.tags.includes(t))) return [];
    if (q.difficulty && e.difficulty !== q.difficulty) return [];
    return [
      {
        entry: toEntry(e, false),
        score: h.score,
        match_type: matchType(h.kw_score, h.vec_score),
        space_name: spaceName.get(e.space_id) ?? '',
        category_name: catName.get(e.category_id) ?? null,
        highlights: h.kw_score > 0 ? highlightsOf(e, q.query) : [],
      },
    ];
  });
}

/** POST /search。不计限额。语义不可用时降级关键词，不报错；keyword 模式不调 embedder。 */
export async function search(ctx: Ctx, body: unknown) {
  const q = parseSearch(asObject(body));
  let modeUsed: SearchMode = q.mode;
  let degraded = false;
  let query_vec: number[] | null = null;
  if (q.mode !== 'keyword') {
    try {
      // 关键词仍用原文 q.query。向量只看占位后的副本。
      const [vec] = await ctx.embedder.embed([maskPiiPlaceholders(q.query)], 'embedding');
      if (!vec?.length) throw new Error('empty embedding');
      query_vec = vec;
    } catch {
      modeUsed = 'keyword';
      degraded = true;
    }
  }
  const { hits, total } = await ctx.repo.searchEntries(ctx.userId, {
    ...q,
    mode: modeUsed,
    query_vec,
    model: ctx.embedder.model,
  });
  const items = await hydrate(ctx, hits, q);
  return {
    items,
    has_more: q.offset + hits.length < total,
    total,
    mode_used: modeUsed,
    degraded,
  };
}
