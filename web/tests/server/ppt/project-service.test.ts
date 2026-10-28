/** Q27-03：同一组创建、读取、更新在 MemoryPptProjectRepo 与假 Supabase 上结果一致。 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Ctx } from '@/server/kb/context';
import { MemoryRepo } from '@/server/kb/repo/memory';
import {
  createPptProjectOnRepo,
  getPptProjectOnRepo,
  updatePptProjectOnRepo,
} from '@/server/ppt/project-service';
import { MemoryPptProjectRepo, PptDb, type PptProjectRepo } from '@/server/ppt/projects';
import { SupabasePptProjectRepo } from '@/server/ppt/repo-supabase';
import { OTHER, UID, memCtx } from '../kb/helpers';
import { table } from './repo-contract.test';

afterEach(() => vi.restoreAllMocks());

const pages = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ title: `第${i + 1}页`, points: ['甲', '乙'] }));

function miss(e: unknown) {
  const x = e as { code?: string; status?: number; message?: string; details?: unknown };
  return { code: x.code, status: x.status, message: x.message, details: x.details };
}

async function conv(
  repo: MemoryRepo,
  userId: string,
  type: 'chat' | 'reading',
  book: string | null,
) {
  return repo.insertConversation({
    user_id: userId,
    type,
    title: null,
    use_kb: false,
    space_scope: { mode: 'all' },
    book_title: book,
    book_author: null,
  });
}

async function run(repo: PptProjectRepo) {
  const kb = new MemoryRepo();
  const ctx = memCtx(kb, UID);
  const other = memCtx(kb, OTHER);
  const chat = await conv(kb, UID, 'chat', null);
  const reading = await conv(kb, UID, 'reading', '深度工作');
  const foreign = await conv(kb, OTHER, 'reading', '他人书');
  const trace: unknown[] = [];
  const note = async (p: Promise<unknown>) => {
    try {
      trace.push(await p);
    } catch (e) {
      trace.push(miss(e));
    }
  };
  const make = (user: Ctx, id: string) =>
    createPptProjectOnRepo(user, repo, { conversation_id: id });
  const edit = (user: Ctx, id: string, body: unknown) =>
    updatePptProjectOnRepo(user, repo, id, body);
  await note(make(ctx, chat.id));
  await note(make(ctx, crypto.randomUUID()));
  await note(make(ctx, foreign.id));
  const created = await make(ctx, reading.id);
  trace.push(created);
  const stored = await repo.get(UID, created.id);
  trace.push({
    template_id: stored?.template_id,
    templateSelected: stored?.templateSelected,
    file_key: stored?.file_key,
  });
  await note(getPptProjectOnRepo(other, repo, created.id));
  await note(edit(other, created.id, { scope: { pages: 8 } }));
  trace.push(await getPptProjectOnRepo(ctx, repo, created.id));
  await note(edit(ctx, created.id, { outline: pages(2) }));
  await note(edit(ctx, created.id, { outline: pages(31) }));
  await note(edit(ctx, created.id, { scope: { pages: 2 } }));
  const outlined = await edit(ctx, created.id, { outline: pages(3), template_id: 'ink_wash' });
  if (outlined.outline?.[0]) outlined.outline[0].title = '改返回值';
  trace.push(await getPptProjectOnRepo(ctx, repo, created.id));
  trace.push(
    (await edit(ctx, created.id, { scope: { audience: '读书笔记', pages: 8 } })).stale_flags,
  );
  await repo.update(UID, created.id, {
    file_key: `${UID}/deck.pptx`,
    file_expires_at: '2026-11-27T00:00:00.000Z',
    download_url_expires_at: '2026-11-04T00:00:00.000Z',
    status: 'succeeded',
  });
  const filed = await edit(ctx, created.id, {
    step: 'scope',
    scope: { focus_chapters: ['第2章'] },
  });
  trace.push({
    flags: filed.stale_flags,
    step: filed.step,
    file_expires_at: filed.file_expires_at,
  });
  const long = await edit(ctx, created.id, { outline: pages(30) });
  trace.push({ n: long.outline?.length, flags: long.stale_flags });
  trace.push((await edit(ctx, created.id, { template_id: 'ink_wash' })).stale_flags);
  trace.push((await edit(ctx, created.id, { template_id: 'clear_blue' })).stale_flags);
  await note(edit(ctx, created.id, { outline: pages(2) }));
  trace.push((await getPptProjectOnRepo(ctx, repo, created.id)).outline?.length);
  expect(await repo.get(OTHER, created.id)).toBeNull();
  expect(JSON.stringify(await repo.get(UID, created.id))).not.toContain('"bytes"');
  return trace;
}

describe('PPT 项目仓库', () => {
  it('AC-12-4 MemoryPptProjectRepo 与假 Supabase 的创建、读取、更新一致，跨用户 404，页数越界 400', async () => {
    let seq = 0;
    const uuid = () =>
      `00000000-0000-4000-8000-${(++seq).toString(16).padStart(12, '0')}` as ReturnType<
        typeof crypto.randomUUID
      >;
    vi.spyOn(crypto, 'randomUUID').mockImplementation(uuid);
    const memory = await run(
      new MemoryPptProjectRepo(new PptDb(), () => new Date(Date.UTC(2026, 9, 28))),
    );
    seq = 0;
    expect(await run(new SupabasePptProjectRepo(table()))).toEqual(memory);
    expect(memory[3]).toMatchObject({
      template_id: 'candy_purple',
      status: 'draft',
      step: 'scope',
      scope: { book_title: '深度工作', audience: '团队分享', pages: 12 },
    });
    expect(memory[3]).not.toHaveProperty('outline');
    expect(memory[4]).toMatchObject({ template_id: null, templateSelected: false });
    expect(memory[5]).toMatchObject({ code: 'NOT_FOUND', status: 404 });
    expect(memory[6]).toMatchObject({ code: 'NOT_FOUND', status: 404 });
    expect(memory[8]).toMatchObject({
      status: 400,
      message: '页数需在 3–30 之间',
      details: { field: 'outline', reason: 'pages_range' },
    });
  });
});
