import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { server } from '@/mocks/node';
import { SupabaseCoreRepo } from '@/server/kb/repo/supabase';
import type { OrganizeOutput, UploadTextRow } from '@/server/kb/repo/types';
import { gate, withUsers, type LocalDb } from './local';

/**
 * 真库：整理任务与上传文本。
 * insertOrganizeTask 之后 getOrganizeTask 读回全部字段。
 * markOrganizeConfirmed 第一次 true，第二次 false，确认标记保持。
 * 别的用户 get 为 null，confirm 为 false，行不变。
 * getUploadTexts 只返回本人，并按传入 id 过滤；空数组返回空。
 * 没有本机 URL 时 gate() 跳过，不连接远程库。只清理本次创建的用户。
 */
const opened = gate();

function repoOf(client: SupabaseClient, admin: SupabaseClient) {
  return new SupabaseCoreRepo(client, admin);
}

function outputOf(entryId: string): OrganizeOutput {
  return {
    original_text: '把这段整理成笔记',
    items: [{ title: '标题', content_md: '正文' }],
    hint: '这本书已经有 1 条笔记',
    duplicates: [{ item_index: 0, entry_id: entryId, title: '旧标题' }],
    confirmed: false,
  };
}

async function insertUpload(
  client: SupabaseClient,
  userId: string,
  text: string,
  purpose: UploadTextRow['purpose'],
): Promise<UploadTextRow> {
  const row = await client
    .from('upload_file')
    .insert({
      user_id: userId,
      purpose,
      filename: 'note.txt',
      mime: 'text/plain',
      size: 12,
      storage_key: `${userId}/${crypto.randomUUID()}.txt`,
      parse_status: 'done',
      extracted_text: text,
    })
    .select('id,user_id,purpose,parse_status,extracted_text,file_deleted_at')
    .single();
  if (row.error || !row.data) throw new Error(`upload_file ${row.error?.code ?? 'missing'}`);
  return row.data as UploadTextRow;
}

describe('整理任务与上传文本真库', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  beforeAll(() => {
    server.close();
  });

  it('insertOrganizeTask 之后 getOrganizeTask 字段完整', async () => {
    await withUsers(db, async ({ admin, a }) => {
      const repo = repoOf(a.client, admin);
      const inputRef = { source: 'paste', allow_split: true };
      const output = outputOf(crypto.randomUUID());
      const inserted = await repo.insertOrganizeTask({
        user_id: a.id,
        type: 'organize',
        input_ref: inputRef,
        output,
        model: 'grok-test',
      });
      const got = await repo.getOrganizeTask(a.id, inserted.id);
      expect(got).toEqual({
        id: inserted.id,
        user_id: a.id,
        type: 'organize',
        input_ref: inputRef,
        output,
        status: 'succeeded',
        error: null,
        model: 'grok-test',
        created_at: inserted.created_at,
        finished_at: inserted.finished_at,
      });
      expect(Date.parse(got?.created_at ?? '')).not.toBeNaN();
      expect(Date.parse(got?.finished_at ?? '')).not.toBeNaN();
    });
  }, 60_000);

  it('markOrganizeConfirmed 首次返回 true，再次返回 false', async () => {
    await withUsers(db, async ({ admin, a }) => {
      const repo = repoOf(a.client, admin);
      const output = outputOf(crypto.randomUUID());
      const inserted = await repo.insertOrganizeTask({
        user_id: a.id,
        type: 'split',
        input_ref: { source: 'upload', allow_split: true },
        output,
        model: null,
      });
      expect(await repo.markOrganizeConfirmed(a.id, inserted.id)).toBe(true);
      const once = await repo.getOrganizeTask(a.id, inserted.id);
      expect(once?.output).toEqual({ ...output, confirmed: true });
      expect(once?.model).toBeNull();
      expect(await repo.markOrganizeConfirmed(a.id, inserted.id)).toBe(false);
      const twice = await repo.getOrganizeTask(a.id, inserted.id);
      expect(twice?.output.confirmed).toBe(true);
      expect(twice?.output.original_text).toBe(output.original_text);
      expect(twice?.output.items).toEqual(output.items);
    });
  }, 60_000);

  it('别的用户 get 与 confirm 都失败，任务仍未确认', async () => {
    await withUsers(db, async ({ admin, a, b }) => {
      const own = repoOf(a.client, admin);
      const other = repoOf(b.client, admin);
      const inserted = await own.insertOrganizeTask({
        user_id: a.id,
        type: 'reading_to_entry',
        input_ref: { source: 'reading', allow_split: false },
        output: outputOf(crypto.randomUUID()),
        model: 'grok-test',
      });
      expect(await other.getOrganizeTask(b.id, inserted.id)).toBeNull();
      expect(await other.markOrganizeConfirmed(b.id, inserted.id)).toBe(false);
      expect(await own.markOrganizeConfirmed(b.id, inserted.id)).toBe(false);
      const kept = await own.getOrganizeTask(a.id, inserted.id);
      expect(kept?.output.confirmed).toBe(false);
      const raw = await admin.from('ai_task').select('output').eq('id', inserted.id).single();
      expect(raw.error).toBeNull();
      expect((raw.data?.output as OrganizeOutput).confirmed).toBe(false);
    });
  }, 60_000);

  it('getUploadTexts 只返回本人，按 id 过滤，空数组返回空', async () => {
    await withUsers(db, async ({ admin, a, b }) => {
      const own = repoOf(a.client, admin);
      const other = repoOf(b.client, admin);
      const first = await insertUpload(a.client, a.id, '甲的第一份', 'entry');
      const second = await insertUpload(a.client, a.id, '甲的第二份', 'reading');
      const kept = await insertUpload(a.client, a.id, '甲没被点名', 'jd');
      const theirs = await insertUpload(b.client, b.id, '乙的正文', 'entry');
      const picked = await own.getUploadTexts(a.id, [second.id, theirs.id, first.id]);
      expect(picked.map((row) => row.id).sort()).toEqual([first.id, second.id].sort());
      expect(picked).toEqual(
        expect.arrayContaining([
          {
            id: first.id,
            user_id: a.id,
            purpose: 'entry',
            parse_status: 'done',
            extracted_text: '甲的第一份',
            file_deleted_at: null,
          },
          {
            id: second.id,
            user_id: a.id,
            purpose: 'reading',
            parse_status: 'done',
            extracted_text: '甲的第二份',
            file_deleted_at: null,
          },
        ]),
      );
      expect(picked.some((row) => row.id === kept.id || row.id === theirs.id)).toBe(false);
      expect(await own.getUploadTexts(a.id, [])).toEqual([]);
      expect(await own.getUploadTexts(a.id, [theirs.id, crypto.randomUUID()])).toEqual([]);
      const otherRows = await other.getUploadTexts(b.id, [first.id, theirs.id, kept.id]);
      expect(otherRows).toEqual([
        {
          id: theirs.id,
          user_id: b.id,
          purpose: 'entry',
          parse_status: 'done',
          extracted_text: '乙的正文',
          file_deleted_at: null,
        },
      ]);
    });
  }, 60_000);
});
