// node 环境：jsdom 的 FormData 与 undici fetch 不互通，multipart 上传需在 node 下测
/** FE-3 调用层 × 有状态 mock 集成测试 */
import { beforeEach, describe, expect, it } from 'vitest';
import { server } from '@/mocks/node';
import {
  knowledgeHandlers,
  mockKnowledge,
  ORGANIZE_DAILY,
  SPACE_MAX,
} from '@/mocks/fe-b-knowledge';
import { request } from '@/lib/api/client';
import * as k from '@/lib/knowledge/api';
import { runOrganize } from '@/lib/knowledge/organize';
import { ApiError } from '@/lib/errors';
import { setAccessToken } from '@/lib/api/session';

const fail = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as ApiError;
  }
  throw new Error('expected failure');
};

beforeEach(() => {
  server.use(...knowledgeHandlers);
  mockKnowledge.reset();
  setAccessToken('mock-access');
});

describe('spaces / categories', () => {
  it('列表、重名 409、上限 LIMIT_EXCEEDED、删除需确认名', async () => {
    const [sp] = await k.listSpaces();
    expect(sp!.name).toBe('数据开发');
    expect((await fail(k.createSpace({ name: '数据开发', type: 'custom' }))).code).toBe(
      'CONFLICT_NAME_EXISTS',
    );
    for (let i = 1; i < SPACE_MAX; i++) await k.createSpace({ name: `s${i}`, type: 'custom' });
    const e = await fail(k.createSpace({ name: 'over', type: 'custom' }));
    expect(k.limitOf(e)).toEqual({ resource: 'space', limit: SPACE_MAX });
    const s2 = (await k.listSpaces())[1]!;
    expect((await fail(k.deleteSpace(s2.id!, 'wrong'))).code).toBe('VALIDATION_ERROR');
    await k.deleteSpace(s2.id!, s2.name!);
    expect(await k.listSpaces()).toHaveLength(SPACE_MAX - 1);
  });
  it('spaces_20 场景把列表补到 20 并含读书系统空间，再取一次不改 id', async () => {
    const spaces = await request<k.Space[]>('get', '/spaces', {
      headers: { 'x-kb-scenario': 'spaces_20' },
    });
    expect(spaces).toHaveLength(SPACE_MAX);
    const reading = spaces.filter((s) => s.is_system && s.type === 'reading');
    expect(reading.map((s) => s.name)).toEqual(['读书']);
    const again = await request<k.Space[]>('get', '/spaces', {
      headers: { 'x-kb-scenario': 'spaces_20' },
    });
    expect(again.map((s) => s.id)).toEqual(spaces.map((s) => s.id));
    mockKnowledge.reset();
    expect((await k.listSpaces()).map((s) => s.name)).toEqual(['数据开发']);
  });
  it('分类：新建/重命名/排序/有条目删除需 mode', async () => {
    const [sp] = await k.listSpaces();
    const cats = await k.listCategories(sp!.id!);
    expect(cats.map((c) => c.name)).toEqual(['数据建模', 'OLAP（ClickHouse）']);
    const c = await k.createCategory(sp!.id!, '  调度 ');
    expect(c.name).toBe('调度');
    await k.renameCategory(c.id!, '任务调度');
    await k.reorderCategories(sp!.id!, [c.id!, cats[0]!.id!, cats[1]!.id!]);
    expect((await k.listCategories(sp!.id!))[0]!.name).toBe('任务调度');
    const e = await fail(k.deleteCategory(cats[0]!.id!));
    expect(k.isModeRequired(e)).toBe(true);
    expect(k.modeRequiredCountOf(e)).toBe(1);
    await k.deleteCategory(cats[0]!.id!, { mode: 'move', target_category_id: c.id! });
    expect((await k.listCategories(sp!.id!)).find((x) => x.id === c.id)!.entry_count).toBe(1);
  });
});

describe('entries（excerpt + version 乐观锁）', () => {
  it('列表不含 content_md、带 excerpt；详情有全文', async () => {
    const { items, next_cursor } = await k.listEntries({ sort: 'updated_desc', limit: 20 });
    expect(items[0]!.content_md).toBeUndefined();
    expect(items[0]!.excerpt).toMatch(/^星型模型/);
    expect(next_cursor).toBeNull();
    expect((await k.getEntry(items[0]!.id!)).content_md).toContain('雪花模型');
  });
  it('PATCH 带 version：成功 +1；旧 version → version_conflict', async () => {
    const [e] = (await k.listEntries()).items;
    const u = await k.updateEntry(e!.id!, e!.version!, { title: '新标题', content_md: '# 新内容' });
    expect([u.version, u.excerpt]).toEqual([e!.version! + 1, '新内容']);
    const err = await fail(k.updateEntry(e!.id!, e!.version!, { title: 'x' }));
    expect(k.isVersionConflict(err)).toBe(true);
    expect(k.currentVersionOf(err)).toBe(u.version);
    mockKnowledge.bumpVersion(e!.id!);
    expect(k.isVersionConflict(await fail(k.updateEntry(e!.id!, u.version!, {})))).toBe(true);
  });
  it('分页 cursor、筛选、删除后 404', async () => {
    const [sp] = await k.listSpaces();
    for (let i = 0; i < 3; i++)
      await k.createEntry({ space_id: sp!.id!, title: `t${i}`, difficulty: 'junior' });
    const p1 = await k.listEntries({ limit: 2 });
    expect(p1.next_cursor).toBe('2');
    const p2 = await k.listEntries({ limit: 2, cursor: p1.next_cursor! });
    expect(p2.items).toHaveLength(2);
    expect((await k.listEntries({ difficulty: 'junior' })).items).toHaveLength(3);
    await k.deleteEntry(p2.items[0]!.id!);
    expect((await fail(k.getEntry(p2.items[0]!.id!))).code).toBe('NOT_FOUND');
  });
});

/** 一页，括号里 19 个可见字。有 /Type /Page，不是仅文件头。 */
function sparsePdfPage() {
  const text = 'a'.repeat(19);
  const stream = `BT (${text}) Tj ET`;
  return [
    '%PDF-1.4',
    '1 0 obj << /Type /Page /Contents 2 0 R >> endobj',
    `2 0 obj << /Length ${stream.length} >> stream`,
    stream,
    'endstream endobj',
    '%%EOF',
  ].join('\n');
}

describe('files', () => {
  it('上传成功 / 415 / 扫描件 422', async () => {
    const ok = await k.uploadFile(new File(['hello'], 'a.md', { type: 'text/markdown' }));
    expect(ok.parse_status).toBe('done');
    expect((await fail(k.uploadFile(new File(['x'], 'a.docx')))).code).toBe(
      'UNSUPPORTED_FILE_TYPE',
    );
    expect((await fail(k.uploadFile(new File(['<html></html>'], 'notes.pdf')))).code).toBe(
      'UNSUPPORTED_FILE_TYPE',
    );
    // 有页对象且可见字不足每页 20。文件名里的 scanned 不再代替魔数。
    expect((await fail(k.uploadFile(new File([sparsePdfPage()], 'scanned.pdf')))).code).toBe(
      'SCANNED_PDF',
    );
    // 仅 %PDF- 头无法解析：201 parse_fail_reason=corrupt，不是 422。
    const header = await k.uploadFile(new File(['%PDF-1.4\n'], 'short-real.pdf'));
    expect(header.parse_status).toBe('failed');
    expect(header.parse_fail_reason).toBe('corrupt');
  });
});

describe('organize（同步）+ confirm', () => {
  it('切分、duplicates、扣次、确认入库', async () => {
    const r = await runOrganize({ source: { text: '星型模型\n要点\n\n全新的段落' } });
    expect(r.items).toHaveLength(2);
    expect(r.duplicates?.[0]).toMatchObject({ item_index: 0, title: '星型模型和雪花模型的区别' });
    expect(r.quota_remaining).toBe(ORGANIZE_DAILY - 1);
    const space = (await k.listSpaces())[0]!;
    const category = (await k.listCategories(space.id!))[0]!;
    const saved = await k.confirmOrganize(r.task_id!, {
      items: [{ ...r.items![1]!, space_id: space.id!, category_id: category.id! }],
    });
    expect(saved[0]!.status).toBe('active');
    expect(saved[0]!.source_type).toBe('ai');
    const again = await fail(k.confirmOrganize(r.task_id!, { items: [r.items![0]!] }));
    expect(again.code).toBe('STATE_CONFLICT');
    expect(again.details).toEqual({ reason: 'already_confirmed' });
  });
  it('超时 AI_TIMEOUT', async () => {
    expect((await fail(runOrganize({ source: { text: '[mock:timeout]' } }))).code).toBe(
      'AI_TIMEOUT',
    );
  });
});

describe('search', () => {
  it('命中带 entry.excerpt、highlights、total；降级', async () => {
    const r = await k.search({ query: ' 星型 ' });
    expect(r.total).toBe(1);
    expect(r.items[0]!.entry!.excerpt).toBeTruthy();
    expect(r.items[0]!.highlights![0]).toContain('<mark>星型</mark>');
    expect(r.degraded).toBe(false);
    const d = await k.search({ query: '星型[mock:degraded]' });
    expect([d.degraded, d.mode_used]).toEqual([true, 'keyword']);
    expect((await k.search({ query: '不存在' })).total).toBe(0);
  });

  it('embed_gate 语义跳过 pending；embed_advance 之后语义可命中', async () => {
    const pending = await request<k.SearchResult>('post', '/search', {
      body: { query: '星型', mode: 'semantic' },
      headers: { 'x-mock-scenario': 'embed_gate' },
    });
    expect(pending.total).toBe(0);
    expect(pending.mode_used).toBe('semantic');
    const keyword = await request<k.SearchResult>('post', '/search', {
      body: { query: '星型', mode: 'keyword' },
      headers: { 'x-mock-scenario': 'embed_gate' },
    });
    expect(keyword.total).toBe(1);
    expect(keyword.items[0]!.match_type).toBe('keyword');
    const list = await request<k.EntryList>('get', '/entries', {
      headers: { 'x-mock-scenario': 'embed_advance' },
    });
    expect(list.items.every((item) => item.embedding_status === 'done')).toBe(true);
    const semantic = await request<k.SearchResult>('post', '/search', {
      body: { query: '星型', mode: 'semantic' },
      headers: { 'x-mock-scenario': 'embed_gate' },
    });
    expect(semantic.total).toBe(1);
    expect(semantic.items[0]!.match_type).toBe('semantic');
    const plain = await k.search({ query: '星型', mode: 'semantic' });
    expect(plain.total).toBe(1);
    expect(plain.items[0]!.match_type).toBe('keyword');
  });
});
