import type { SupabaseClient } from '@supabase/supabase-js';

export const FAKE_SIGNED_URL =
  'https://abc.supabase.co/storage/v1/object/sign/ppt/file.pptx?token=eyJ.e30.sig';

type Row = Record<string, unknown>;

/** 内存 ppt_project 表和 ppt 桶。两个 SupabasePptProjectRepo 传入同一个 client。 */
export function fakePptTable(onPut?: () => Promise<void> | void) {
  const rows: Row[] = [];
  const uploads: {
    bucket: string;
    key: string;
    body: Uint8Array;
    mime?: string;
    upsert?: boolean;
  }[] = [];
  const signs: { bucket: string; path: string; expiresIn: number }[] = [];
  let n = 0;
  let failPut = false;
  const now = () => new Date(Date.UTC(2026, 9, 28, 0, 0, n++)).toISOString();
  const client = {
    from: () => {
      const filters: [string, unknown][] = [];
      let ins: Row | null = null;
      let upd: Row | null = null;
      const run = () => {
        if (ins) {
          const at = now();
          const row = {
            id: crypto.randomUUID(),
            step: 'scope',
            status: 'draft',
            link_reissue_count: 0,
            link_reissue_date: null,
            created_at: at,
            updated_at: at,
            ...ins,
          };
          rows.push(row);
          return row;
        }
        const hit = rows.filter((row) => filters.every(([k, v]) => row[k] === v));
        if (upd) for (const row of hit) Object.assign(row, upd, { updated_at: now() });
        return hit[0] ?? null;
      };
      const api: Record<string, unknown> = {
        select: () => api,
        insert: (body: Row) => ((ins = body), api),
        update: (body: Row) => ((upd = body), api),
        eq: (k: string, v: unknown) => (filters.push([k, v]), api),
        order: () => api,
        maybeSingle: () => Promise.resolve({ data: run(), error: null }),
        single: () => {
          const data = run();
          return Promise.resolve(
            data ? { data, error: null } : { data: null, error: { code: 'PGRST116' } },
          );
        },
        then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) =>
          Promise.resolve({ data: run(), error: null }).then(ok, bad),
      };
      return api;
    },
    storage: {
      from(bucket: string) {
        return {
          upload: async (
            key: string,
            body: Uint8Array,
            opt?: { contentType?: string; upsert?: boolean },
          ) => {
            uploads.push({ bucket, key, body, mime: opt?.contentType, upsert: opt?.upsert });
            if (onPut) await onPut();
            return failPut
              ? { data: null, error: { message: 'put failed' } }
              : { data: { path: key }, error: null };
          },
          createSignedUrl: (path: string, expiresIn: number) => {
            signs.push({ bucket, path, expiresIn });
            return Promise.resolve({ data: { signedUrl: FAKE_SIGNED_URL }, error: null });
          },
        };
      },
    },
  };
  return {
    client: client as unknown as SupabaseClient,
    rows,
    uploads,
    signs,
    setFail: (v: boolean) => {
      failPut = v;
    },
  };
}
