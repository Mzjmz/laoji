import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { server } from '@/mocks/node';
import type { Ctx } from '@/server/kb/context';
import type { EventRow } from '@/server/kb/repo/types';
import { MemoryRepo } from '@/server/kb/repo/memory';
import {
  acceptPptDownloadUrl,
  createPptStorageSigner,
  PptDownloadDb,
  PPT_LINK_TTL_SEC,
  reissuePptDownloadLink,
  signPptDownloadUrl,
  type PptDownloadRow,
  type PptDownloadSigner,
} from '@/server/ppt/download';
import { SupabasePptProjectRepo } from '@/server/ppt/repo-supabase';
import { savePptDownloadSupabase } from '@/server/ppt/supabase-adapter';
import { PPTX_MIME, pptObjectKey } from '@/server/ppt/storage';
import { gate, serviceClient, withUsers, type LocalDb } from './local';

/**
 * 真库：ppt 项目、下载记录、export_job、超期文件清扫。
 * 不重复 local-supabase.test.ts 的大纲 3–30 与跨用户 ppt_project。
 * ppt_project 没有 deleted_at。所有者 DELETE 是硬删。
 * 列表用 range 分页，与仓库 list 的 updated_at 降序对齐。
 * 过期用更新时间戳，不 sleep。Storage 只打本机桶。
 * cron/purge.ts 只硬删 30 天前软删的知识库行。超期 ppt / export 文件由 cron/daily.ts 清扫。
 * 没有本机 URL 时 gate() 跳过。只清理本次创建的用户、模板和对象。
 */
const opened = gate();
const OPEN = '2026-10-28T03:00:00.000Z';
const OPEN_MS = Date.parse(OPEN);
const FILE_UNTIL = '2026-11-27T03:00:00.000Z';
const ENTRY_UNTIL = '2026-11-04T03:00:00.000Z';
const PAGE = 2;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

function fail(scope: string, error: { code?: string } | null): never {
  throw new Error(`${scope} ${error?.code ?? 'failed'}`);
}

function ctxFor(userId: string, now: Date): Ctx {
  return {
    repo: new MemoryRepo(),
    clock: { now: () => new Date(now.getTime()) },
    userId,
    embedder: { model: 't38', embed: async () => [] },
    llm: {
      chat: async () => {
        throw new Error('no llm');
      },
      async *stream() {
        throw new Error('no llm');
      },
    },
    rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
  };
}

function eventsOf(ctx: Ctx): EventRow[] {
  if (!(ctx.repo instanceof MemoryRepo)) throw new Error('memory repo');
  return ctx.repo.events;
}

function assertLocalSigned(url: string, api: string, service: string) {
  if (service && url.includes(service)) throw new Error('signed url contains service role key');
  if (url.includes('files.local')) throw new Error('signed url uses files.local');
  let host = '';
  try {
    host = new URL(url).host;
  } catch {
    throw new Error('signed url is not absolute');
  }
  const expected = new URL(api);
  if (host !== expected.host || !LOCAL_HOSTS.has(expected.hostname)) {
    throw new Error(`signed url host ${host}`);
  }
}

async function conversation(client: SupabaseClient, userId: string): Promise<string> {
  const conv = await client
    .from('conversation')
    .insert({ user_id: userId, type: 'reading' })
    .select('id')
    .single();
  if (conv.error || !conv.data?.id) fail('conversation', conv.error);
  return conv.data.id;
}

async function pageIds(client: SupabaseClient, userId: string) {
  const ids: string[] = [];
  let pages = 0;
  for (let from = 0; from < 40; from += PAGE) {
    const res = await client
      .from('ppt_project')
      .select('id')
      .eq('user_id', userId)
      .order('updated_at', { ascending: false })
      .order('id', { ascending: false })
      .range(from, from + PAGE - 1);
    if (res.error) fail('page', res.error);
    const chunk = (res.data ?? []).map((row) => row.id);
    if (chunk.length === 0) return { ids, pages };
    pages += 1;
    ids.push(...chunk);
    if (chunk.length < PAGE) return { ids, pages };
  }
  throw new Error('page cap');
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

async function loadDownload(
  admin: SupabaseClient,
  userId: string,
  id: string,
): Promise<PptDownloadRow> {
  const res = await admin
    .from('ppt_project')
    .select(
      'id,user_id,status,file_key,file_expires_at,download_url_expires_at,link_reissue_date,link_reissue_count',
    )
    .eq('user_id', userId)
    .eq('id', id)
    .single();
  if (res.error || !res.data) fail('ppt_project', res.error);
  const raw = res.data;
  const status = raw.status;
  if (
    status !== 'draft' &&
    status !== 'queued' &&
    status !== 'generating' &&
    status !== 'succeeded' &&
    status !== 'failed'
  ) {
    throw new Error('ppt status');
  }
  const fileKey = text(raw.file_key);
  return {
    id: String(raw.id),
    userId: String(raw.user_id),
    status,
    fileKey,
    filePresent: fileKey !== null,
    fileExpiresAt: text(raw.file_expires_at),
    downloadUrlExpiresAt: text(raw.download_url_expires_at),
    linkReissueDate: text(raw.link_reissue_date)?.slice(0, 10) ?? null,
    linkReissueCount: typeof raw.link_reissue_count === 'number' ? raw.link_reissue_count : 0,
  };
}

async function putObject(
  admin: SupabaseClient,
  bucket: 'ppt' | 'exports',
  key: string,
  mime: string,
) {
  const put = await admin.storage.from(bucket).upload(key, Buffer.from(`${bucket}-bytes`), {
    contentType: mime,
    upsert: true,
  });
  if (put.error) throw new Error(`${bucket} upload ${put.error.statusCode ?? 'failed'}`);
}

async function stored(admin: SupabaseClient, bucket: string, key: string): Promise<boolean> {
  const got = await admin.storage.from(bucket).download(key);
  return !got.error && got.data != null;
}

const refuseSign: PptDownloadSigner = async () => {
  throw new Error('should not sign');
};

describe('PPT 项目、下载、导出与清理真库', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  beforeAll(() => {
    server.close();
  });

  it('创建与更新后按 updated_at 分页，硬删后行不留在表里', async () => {
    const templateId = `t38${crypto.randomUUID().replaceAll('-', '')}`;
    const admin = serviceClient(db);
    const seeded = await admin
      .from('ppt_template')
      .insert({ id: templateId, name: 't38', is_active: true });
    if (seeded.error) fail('template', seeded.error);
    try {
      await withUsers(db, async ({ a }) => {
        const repo = new SupabasePptProjectRepo(a.client);
        const cid = await conversation(a.client, a.id);
        const ids: string[] = [];
        for (let i = 0; i < 5; i += 1) {
          const created = await repo.create({
            user_id: a.id,
            conversation_id: cid,
            step: 'scope',
            scope: { audience: `人${i}` },
            status: 'draft',
            stale_flags: {},
          });
          ids.push(created.id);
          expect(created).toMatchObject({
            user_id: a.id,
            conversation_id: cid,
            template_id: null,
            templateSelected: false,
            outline: null,
            file_key: null,
          });
        }
        const first = ids[0];
        if (!first) throw new Error('id');
        expect(
          await repo.update(a.id, first, {
            step: 'template',
            scope: { book_title: '库内书', audience: '自己', pages: 12 },
            template_id: templateId,
            status: 'generating',
            stale_flags: { outline: true },
            error: null,
          }),
        ).toMatchObject({ templateSelected: true, status: 'generating' });
        for (let i = 0; i < ids.length; i += 1) {
          const id = ids[i];
          if (!id) throw new Error('id');
          await repo.update(a.id, id, { error: `序${i}` });
        }
        expect(await repo.get(a.id, first)).toMatchObject({
          step: 'template',
          scope: { book_title: '库内书', audience: '自己', pages: 12 },
          template_id: templateId,
          templateSelected: true,
          status: 'generating',
          stale_flags: { outline: true },
          error: '序0',
          outline: null,
        });
        const listed = await repo.list(a.id);
        expect(listed.map((row) => row.id)).toEqual([...ids].reverse());
        for (let i = 1; i < listed.length; i += 1) {
          const prev = listed[i - 1];
          const curr = listed[i];
          if (!prev || !curr) throw new Error('list');
          expect(prev.updated_at > curr.updated_at).toBe(true);
        }
        const paged = await pageIds(a.client, a.id);
        expect(paged.pages).toBe(3);
        expect(paged.ids).toEqual(listed.map((row) => row.id));
        expect(new Set(paged.ids).size).toBe(paged.ids.length);

        const removed = await a.client
          .from('ppt_project')
          .delete()
          .eq('id', first)
          .eq('user_id', a.id)
          .select('id');
        expect(removed.error).toBeNull();
        expect(removed.data).toEqual([{ id: first }]);
        expect(await repo.get(a.id, first)).toBeNull();
        const left = await repo.list(a.id);
        expect(left.map((row) => row.id)).toEqual([...ids].reverse().slice(0, 4));
        const raw = await admin.from('ppt_project').select('id').eq('id', first).maybeSingle();
        expect(raw.error).toBeNull();
        expect(raw.data).toBeNull();
        const again = await pageIds(a.client, a.id);
        expect(again.pages).toBe(2);
        expect(again.ids).toEqual(left.map((row) => row.id));
      });
    } finally {
      const dropped = await admin.from('ppt_template').delete().eq('id', templateId);
      if (dropped.error) fail('template cleanup', dropped.error);
    }
  }, 60_000);

  it('下载记录写入后可签本机链接，过期入口与过期签名被拒，他人签不到', async () => {
    await withUsers(db, async ({ admin, a, b }) => {
      const keys: string[] = [];
      try {
        const repo = new SupabasePptProjectRepo(a.client);
        const project = await repo.create({
          user_id: a.id,
          conversation_id: await conversation(a.client, a.id),
        });
        const key = pptObjectKey(a.id, project.id);
        keys.push(key);
        await putObject(admin, 'ppt', key, PPTX_MIME);
        await savePptDownloadSupabase(admin, {
          id: project.id,
          userId: a.id,
          status: 'succeeded',
          fileKey: key,
          filePresent: true,
          fileExpiresAt: FILE_UNTIL,
          downloadUrlExpiresAt: ENTRY_UNTIL,
          linkReissueDate: null,
          linkReissueCount: 0,
        });
        const storedRow = await loadDownload(admin, a.id, project.id);
        expect(storedRow).toMatchObject({
          status: 'succeeded',
          fileKey: key,
          filePresent: true,
          linkReissueCount: 0,
          linkReissueDate: null,
        });
        expect(Date.parse(storedRow.fileExpiresAt ?? '')).toBe(Date.parse(FILE_UNTIL));
        expect(Date.parse(storedRow.downloadUrlExpiresAt ?? '')).toBe(Date.parse(ENTRY_UNTIL));

        const ctx = ctxFor(a.id, new Date(OPEN));
        const book = new PptDownloadDb();
        book.rows.set(storedRow.id, storedRow);
        const link = await reissuePptDownloadLink(
          ctx,
          book,
          project.id,
          createPptStorageSigner(admin),
          undefined,
          (row) => savePptDownloadSupabase(admin, row),
        );
        assertLocalSigned(link.url, db.url, db.service);
        expect(Date.parse(link.expires_at)).toBe(OPEN_MS + PPT_LINK_TTL_SEC * 1000);
        expect(await loadDownload(admin, a.id, project.id)).toMatchObject({
          linkReissueDate: '2026-10-28',
          linkReissueCount: 1,
        });
        expect(eventsOf(ctx).map((event) => event.props)).toEqual([{ result: 'ok' }]);
        expect(await stored(admin, 'ppt', key)).toBe(true);
        const own = await a.client.storage.from('ppt').download(key);
        expect(own.error).toBeNull();

        const stolen = await b.client.storage.from('ppt').download(key);
        expect(stolen.error).toBeTruthy();
        expect(stolen.data).toBeNull();
        await expect(
          reissuePptDownloadLink(ctxFor(b.id, new Date(OPEN)), book, project.id, refuseSign),
        ).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
        expect(await loadDownload(admin, a.id, project.id)).toMatchObject({ linkReissueCount: 1 });
        expect(eventsOf(ctx)).toHaveLength(1);

        const shifted = await admin
          .from('ppt_project')
          .update({ download_url_expires_at: '2026-10-27T03:00:00.000Z' })
          .eq('id', project.id)
          .eq('user_id', a.id);
        if (shifted.error) fail('shift', shifted.error);
        const expired = await loadDownload(admin, a.id, project.id);
        expect(Date.parse(expired.downloadUrlExpiresAt ?? '')).toBeLessThan(OPEN_MS);
        const closed = new PptDownloadDb();
        closed.rows.set(expired.id, expired);
        await expect(
          reissuePptDownloadLink(ctx, closed, project.id, refuseSign, undefined, (row) =>
            savePptDownloadSupabase(admin, row),
          ),
        ).rejects.toMatchObject({
          code: 'GONE',
          status: 410,
          details: { reason: 'entry_closed' },
        });
        expect(await loadDownload(admin, a.id, project.id)).toMatchObject({ linkReissueCount: 1 });
        expect(eventsOf(ctx).map((event) => event.props)).toEqual([
          { result: 'ok' },
          { result: 'expired' },
        ]);

        const secret = `hmac-${crypto.randomUUID()}`;
        const signed = signPptDownloadUrl(key, new Date(OPEN), secret);
        expect(acceptPptDownloadUrl(signed.url, new Date(OPEN_MS + 9 * 60 * 1000), secret)).toBe(
          true,
        );
        expect(
          acceptPptDownloadUrl(signed.url, new Date(Date.parse(signed.expires_at)), secret),
        ).toBe(false);
      } finally {
        if (keys.length) await admin.storage.from('ppt').remove(keys);
      }
    });
  }, 60_000);
});
