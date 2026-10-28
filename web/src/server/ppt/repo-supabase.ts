import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  assertPptOutline,
  type PptOutlinePage,
  type PptProjectInsert,
  type PptProjectPatch,
  type PptProjectRecord,
  type PptProjectRepo,
  type PptProjectStatus,
  type PptScope,
  type PptStep,
} from './projects';

/** 0002 读写列。不含 link_reissue_*，不含字节。未接入路由。 */
export const PPT_PROJECT_COLS =
  'id,user_id,conversation_id,step,scope,outline,template_id,status,stale_flags,error,file_key,file_expires_at,download_url_expires_at,created_at,updated_at';

const WRITE_KEYS = [
  'step',
  'scope',
  'outline',
  'template_id',
  'status',
  'stale_flags',
  'error',
  'file_key',
  'file_expires_at',
  'download_url_expires_at',
] as const;

type DbError = { code?: string; message?: string } | null;
type Raw = Record<string, unknown>;
const text = (v: unknown) => (typeof v === 'string' ? v : null);

function check<T>(r: { data: T | null; error: DbError }): T | null {
  if (!r.error) return r.data;
  if (r.error.code === '23514') assertPptOutline([]);
  throw new Error(`db error ${r.error.code ?? 'unknown'}`);
}

function rowOf(raw: Raw): PptProjectRecord {
  const template_id = text(raw.template_id);
  const stale = raw.stale_flags;
  return {
    id: String(raw.id),
    user_id: String(raw.user_id),
    conversation_id: String(raw.conversation_id),
    step: raw.step as PptStep,
    scope:
      raw.scope && typeof raw.scope === 'object' && !Array.isArray(raw.scope)
        ? structuredClone(raw.scope as PptScope)
        : null,
    outline: Array.isArray(raw.outline) ? structuredClone(raw.outline as PptOutlinePage[]) : null,
    template_id,
    templateSelected: template_id !== null,
    status: raw.status as PptProjectStatus,
    stale_flags:
      stale && typeof stale === 'object' && !Array.isArray(stale)
        ? { ...(stale as Record<string, boolean>) }
        : {},
    error: text(raw.error),
    file_key: text(raw.file_key),
    file_expires_at: text(raw.file_expires_at),
    download_url_expires_at: text(raw.download_url_expires_at),
    created_at: String(raw.created_at ?? ''),
    updated_at: String(raw.updated_at ?? ''),
  };
}

function payload(input: PptProjectPatch): Raw {
  if (input.outline !== undefined) assertPptOutline(input.outline);
  const out: Raw = {};
  for (const key of WRITE_KEYS) if (input[key] !== undefined) out[key] = input[key] ?? null;
  return out;
}

/** 每条语句都再带 user_id。service_role 会绕过 RLS。 */
export class SupabasePptProjectRepo implements PptProjectRepo {
  constructor(private readonly db: SupabaseClient) {}

  private async one(query: PromiseLike<{ data: unknown; error: DbError }>) {
    const data = check(await query);
    return data ? rowOf(data as Raw) : null;
  }

  async create(input: PptProjectInsert): Promise<PptProjectRecord> {
    const body = payload({ ...input, outline: input.outline ?? null });
    body.user_id = input.user_id;
    body.conversation_id = input.conversation_id;
    const row = await this.one(
      this.db.from('ppt_project').insert(structuredClone(body)).select(PPT_PROJECT_COLS).single(),
    );
    if (!row) throw new Error('db error no_data');
    return row;
  }

  get(userId: string, id: string) {
    return this.one(
      this.db
        .from('ppt_project')
        .select(PPT_PROJECT_COLS)
        .eq('user_id', userId)
        .eq('id', id)
        .maybeSingle(),
    );
  }

  async list(userId: string): Promise<PptProjectRecord[]> {
    const data = check(
      await this.db
        .from('ppt_project')
        .select(PPT_PROJECT_COLS)
        .eq('user_id', userId)
        .order('updated_at', { ascending: false }),
    );
    return ((data ?? []) as Raw[]).map(rowOf);
  }

  async update(userId: string, id: string, patch: PptProjectPatch) {
    const body = structuredClone(payload(patch));
    return this.one(
      this.db
        .from('ppt_project')
        .update(body)
        .eq('user_id', userId)
        .eq('id', id)
        .select(PPT_PROJECT_COLS)
        .maybeSingle(),
    );
  }
}
