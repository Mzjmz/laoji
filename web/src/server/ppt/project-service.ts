import 'server-only';
import type { Ctx } from '@/server/kb/context';
import { HttpError, invalid, notFound } from '@/server/http/respond';
import { asObject, int, oneOf, str, strArray, uuid } from '@/server/http/validate';
import type {
  PptOutlinePage,
  PptProjectPatch,
  PptProjectRecord,
  PptProjectRepo,
  PptProjectStatus,
  PptScope,
  PptStep,
} from './projects';
import { PPT_TEMPLATE_IDS } from './templates';

const STEPS = ['scope', 'outline', 'template', 'generate'] as const;
/** 未选模板库存 null。响应仍显示这套，和 projects.ts 建项初值一致。 */
const DEFAULT_TEMPLATE = 'candy_purple';
type Flags = Record<string, boolean>;

const pagesRange = (field: string): never => {
  throw new HttpError('VALIDATION_ERROR', '页数需在 3–30 之间', { field, reason: 'pages_range' });
};
export function pptScopeFrom(raw: unknown): PptScope {
  const o = asObject(raw, 'scope');
  const scope: PptScope = {};
  if (o.book_title !== undefined)
    scope.book_title = str(o.book_title, 'scope.book_title', { max: 50, trim: true });
  if (o.audience !== undefined)
    scope.audience = str(o.audience, 'scope.audience', { min: 1, max: 20, trim: true });
  if (o.pages !== undefined) {
    const n = int(o.pages, 'scope.pages');
    if (n < 3 || n > 30) pagesRange('scope.pages');
    scope.pages = n;
  }
  if (o.style !== undefined) scope.style = str(o.style, 'scope.style', { max: 40, trim: true });
  if (o.focus_chapters !== undefined) {
    scope.focus_chapters = strArray(o.focus_chapters, 'scope.focus_chapters', 12, 20).map(
      (item, i) => str(item, `scope.focus_chapters[${i}]`, { min: 1, max: 20, trim: true }),
    );
  }
  return scope;
}
/** 键序跟 projects.ts 的对象展开一致，JSON 比较才能判断范围有没有改。 */
export function mergePptScope(current: PptScope, raw: unknown): PptScope {
  return { ...current, ...pptScopeFrom(raw) };
}
export function pptOutlineFrom(raw: unknown): PptOutlinePage[] {
  if (!Array.isArray(raw)) throw invalid('outline', 'must_be_array');
  if (raw.length < 3 || raw.length > 30) pagesRange('outline');
  return raw.map((item, i) => {
    const o = asObject(item, `outline[${i}]`);
    if (!Array.isArray(o.points) || o.points.length < 2 || o.points.length > 5)
      throw invalid(`outline[${i}].points`, 'count');
    return {
      title: str(o.title, `outline[${i}].title`, { min: 1, max: 40, trim: true }),
      points: o.points.map((pt, j) =>
        str(pt, `outline[${i}].points[${j}]`, { min: 1, max: 80, trim: true }),
      ),
    };
  });
}
export const pptTemplateFrom = (raw: unknown) => oneOf(raw, 'template_id', PPT_TEMPLATE_IDS);
export function clearPptStale(flags: Flags, key: string): Flags {
  if (!flags[key]) return flags;
  const next = { ...flags };
  delete next[key];
  return next;
}

export function staleAfterPptScope(
  flags: Flags,
  state: { hasOutline: boolean; templateSelected: boolean; hasFile: boolean },
): Flags {
  const next = { ...flags };
  if (state.hasOutline) next.outline = true;
  if (state.templateSelected) next.template = true;
  if (state.hasFile) next.generate = true;
  return next;
}

export function staleAfterPptOutline(flags: Flags, hasFile: boolean): Flags {
  const next = clearPptStale(flags, 'outline');
  return hasFile ? { ...next, generate: true } : next;
}

export function staleAfterPptTemplate(flags: Flags, markGenerate: boolean): Flags {
  return clearPptStale(markGenerate ? { ...flags, generate: true } : flags, 'template');
}

export function assertPptStep(
  step: PptStep,
  state: { hasOutline: boolean; templateSelected: boolean; status: PptProjectStatus },
): void {
  if (step === 'outline' && !state.hasOutline) throw invalid('step', 'not_reached');
  if (step === 'template' && !state.templateSelected) throw invalid('step', 'not_reached');
  if (step === 'generate' && state.status !== 'succeeded') throw invalid('step', 'not_reached');
}

const shown = (id: string | null) => id ?? DEFAULT_TEMPLATE;

export function planPptProjectPatch(row: PptProjectRecord, body: unknown): PptProjectPatch {
  const b = asObject(body);
  if (!['step', 'scope', 'outline', 'template_id'].some((key) => b[key] !== undefined))
    throw invalid('body', 'empty');
  let scope = row.scope ?? {};
  let outline = row.outline;
  let templateId = row.template_id;
  let flags = { ...row.stale_flags };
  let touched = false;
  const hasFile = Boolean(row.file_key);
  const patch: PptProjectPatch = {};
  if (b.scope !== undefined) {
    const next = mergePptScope(scope, b.scope);
    if (JSON.stringify(next) !== JSON.stringify(scope)) {
      flags = staleAfterPptScope(flags, {
        hasOutline: Boolean(outline),
        templateSelected: templateId !== null,
        hasFile,
      });
      touched = true;
    }
    scope = next;
    patch.scope = next;
  }
  if (b.outline !== undefined) {
    outline = pptOutlineFrom(b.outline);
    flags = staleAfterPptOutline(flags, hasFile);
    patch.outline = outline;
    touched = true;
  }
  if (b.template_id !== undefined) {
    const next = pptTemplateFrom(b.template_id);
    flags = staleAfterPptTemplate(flags, hasFile && next !== shown(templateId));
    templateId = next;
    patch.template_id = next;
    touched = true;
  }
  if (b.step !== undefined) {
    const step = oneOf(b.step, 'step', STEPS);
    assertPptStep(step, {
      hasOutline: Boolean(outline),
      templateSelected: templateId !== null,
      status: row.status,
    });
    patch.step = step;
  }
  if (touched) patch.stale_flags = flags;
  return patch;
}

export function pptProjectView(row: PptProjectRecord) {
  return {
    id: row.id,
    conversation_id: row.conversation_id,
    step: row.step,
    scope: row.scope ?? {},
    ...(row.outline ? { outline: row.outline } : {}),
    template_id: shown(row.template_id),
    status: row.status,
    stale_flags: { ...row.stale_flags },
    file_expires_at: row.file_expires_at,
    download_url_expires_at: row.download_url_expires_at,
    error: row.error,
  };
}

async function own(repo: PptProjectRepo, userId: string, id: string) {
  const row = await repo.get(userId, uuid(id, 'projectId'));
  if (!row) throw notFound();
  return row;
}

export async function createPptProjectOnRepo(ctx: Ctx, repo: PptProjectRepo, body: unknown) {
  const conversationId = uuid(asObject(body).conversation_id, 'conversation_id');
  const conv = await ctx.repo.getConversation(ctx.userId, conversationId);
  if (!conv) throw notFound();
  if (conv.type !== 'reading') throw invalid('conversation_id', 'not_reading');
  return pptProjectView(
    await repo.create({
      user_id: ctx.userId,
      conversation_id: conversationId,
      step: 'scope',
      scope: {
        book_title: conv.book_title ?? '',
        audience: '团队分享',
        pages: 12,
        focus_chapters: [],
      },
      outline: null,
      template_id: null,
      status: 'draft',
      stale_flags: {},
      error: null,
    }),
  );
}

export async function getPptProjectOnRepo(ctx: Ctx, repo: PptProjectRepo, id: string) {
  return pptProjectView(await own(repo, ctx.userId, id));
}

export async function updatePptProjectOnRepo(
  ctx: Ctx,
  repo: PptProjectRepo,
  id: string,
  body: unknown,
) {
  const row = await own(repo, ctx.userId, id);
  const next = await repo.update(ctx.userId, row.id, planPptProjectPatch(row, body));
  if (!next) throw notFound();
  return pptProjectView(next);
}
