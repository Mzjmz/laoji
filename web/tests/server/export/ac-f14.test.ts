import { describe, expect, it } from 'vitest';
import { resolveError } from '@/lib/errors';
import { createExport, getExport, type Schedule } from '@/server/export/service';
import { HttpError } from '@/server/http/respond';
import type { MemoryRepo } from '@/server/kb/repo/memory';
import { UID, memCtx } from '../kb/helpers';
import { memoryPorts } from './fakes';
import { unzip } from './unzip';

const DAY_MS = 24 * 60 * 60 * 1000;
const START = Date.parse('2026-10-28T02:00:00.000Z');

function setup() {
  const ctx = memCtx();
  let nowMs = START;
  ctx.clock = { now: () => new Date(nowMs) };
  const bag = memoryPorts(
    async (userId) => (await ctx.repo.getQuotaLimits(userId)).export_daily ?? 0,
  );
  const tasks: Array<() => Promise<void>> = [];
  const schedule: Schedule = (task) => tasks.push(task);
  return {
    ctx,
    ...bag,
    schedule,
    flush: () => Promise.all(tasks.splice(0).map((t) => t())),
    now: () => nowMs,
    setNow: (ms: number) => {
      nowMs = ms;
    },
  };
}

type Harness = ReturnType<typeof setup>;

async function seedSpace(
  repo: MemoryRepo,
  spaceName: string,
  categoryName: string,
  entries: Array<{ title: string; content?: string }>,
) {
  const space = await repo.insertSpace({
    user_id: UID,
    name: spaceName,
    type: 'custom',
    role_key: null,
    description: null,
    icon: null,
    sort: 0,
    is_system: false,
  });
  const cat = await repo.insertCategory({
    user_id: UID,
    space_id: space.id,
    parent_id: null,
    name: categoryName,
    sort: 0,
  });
  const rows = [];
  for (const item of entries) {
    const content = item.content ?? `正文${item.title}`;
    const entry = await repo.insertEntry({
      user_id: UID,
      space_id: space.id,
      category_id: cat.id,
      title: item.title,
      question: `问${item.title}`,
      key_points: [`要点${item.title}`],
      content_md: content,
      tags: [`标签${item.title}`],
      difficulty: 'junior',
      source_type: 'manual',
      source_ref_id: null,
      status: 'active',
    });
    rows.push({
      space: spaceName,
      category: categoryName,
      title: item.title,
      content,
      question: `问${item.title}`,
      point: `要点${item.title}`,
      tag: `标签${item.title}`,
      entry,
    });
  }
  return rows;
}

async function succeededZip(s: Harness) {
  const created = await createExport(s.ctx, { scope: 'all' }, s.schedule, s.ports);
  await s.flush();
  expect((await getExport(s.ctx, created.id, s.ports)).status).toBe('succeeded');
  const buf = s.storage.objects.get(`${UID}/${created.id}.zip`);
  if (!buf) throw new Error('missing zip');
  return unzip(buf);
}

function yamlFront(md: string): { head: string; body: string } | null {
  const matched = md.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!matched) return null;
  return { head: matched[1], body: matched[2] };
}

describe('F14 导出验收', () => {
  it('AC-14-1 两个空间共 10 条，zip 内为空间/分类/标题.md', async () => {
    const s = setup();
    const rows = [
      ...(await seedSpace(
        s.ctx.repo,
        '空间甲',
        '分类甲',
        ['甲1', '甲2', '甲3', '甲4', '甲5'].map((title) => ({ title })),
      )),
      ...(await seedSpace(
        s.ctx.repo,
        '空间乙',
        '分类乙',
        ['乙1', '乙2', '乙3', '乙4', '乙5'].map((title) => ({ title })),
      )),
    ];
    const files = await succeededZip(s);
    const texts = [...files.values()].map((buf) => buf.toString('utf8'));
    for (const row of rows) expect(texts.some((text) => text.includes(row.content))).toBe(true);
    expect([...files.keys()].sort()).toEqual(
      rows.map((row) => `${row.space}/${row.category}/${row.title}.md`).sort(),
    );
  });

  it('AC-14-1 每个文件都有 YAML front matter', async () => {
    const s = setup();
    const rows = [
      ...(await seedSpace(
        s.ctx.repo,
        '空间甲',
        '分类甲',
        ['甲1', '甲2', '甲3', '甲4', '甲5'].map((title) => ({ title })),
      )),
      ...(await seedSpace(
        s.ctx.repo,
        '空间乙',
        '分类乙',
        ['乙1', '乙2', '乙3', '乙4', '乙5'].map((title) => ({ title })),
      )),
    ];
    const files = await succeededZip(s);
    expect(files.size).toBe(10);
    for (const row of rows) {
      const text = [...files.values()]
        .map((buf) => buf.toString('utf8'))
        .find((md) => md.includes(row.content));
      const part = text ? yamlFront(text) : null;
      expect(part).not.toBeNull();
      expect(part!.head).toContain(row.entry.id);
      expect(part!.head).toContain(row.tag);
      expect(part!.head).toContain(row.entry.difficulty);
      expect(part!.head).toContain(row.entry.source_type);
      expect(part!.head).toContain(row.entry.created_at);
      expect(part!.head).toContain(row.entry.updated_at);
      expect(part!.body).toContain(row.question);
      expect(part!.body).toContain(row.point);
      expect(part!.body).toContain(row.content);
    }
  });

  it('AC-14-2 标题中的「/」在文件名里变成「_」', async () => {
    const s = setup();
    await seedSpace(s.ctx.repo, '算法笔记', '算法', [{ title: '二分/查找' }]);
    const files = await succeededZip(s);
    expect([...files.keys()]).toHaveLength(1);
    const name = [...files.keys()][0];
    const parts = name.split('/');
    expect(parts).toHaveLength(3);
    expect(parts[0].startsWith('算法笔记')).toBe(true);
    expect(parts[1].startsWith('算法')).toBe(true);
    expect(parts[2]).toMatch(/^二分_查找.*\.md$/);
    expect(parts[2]).not.toContain('/');
    expect([...files.values()][0].toString('utf8')).toContain('二分/查找');
  });

  it('AC-14-3 没有条目时拒绝导出并提示 export.empty', async () => {
    const s = setup();
    await seedSpace(s.ctx.repo, '空空间', '空分类', []);
    let caught: unknown;
    try {
      const created = await createExport(s.ctx, { scope: 'all' }, s.schedule, s.ports);
      await s.flush();
      await getExport(s.ctx, created.id, s.ports);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(HttpError);
    const err = caught as HttpError;
    const resolved = resolveError(
      { code: err.code, message: err.message, details: err.details },
      'export',
    );
    expect(resolved.key).toBe('export.empty');
    expect(resolved.text).toBe('还没有可导出的条目');
    expect([...s.quota.rows.values()].every((row) => row.status !== 'settled')).toBe(true);
    expect(s.storage.objects.size).toBe(0);
  });

  it('AC-14-4 超过 24 小时返回 GONE 与 export.link_expired', async () => {
    const s = setup();
    await seedSpace(s.ctx.repo, '算法笔记', '算法', [{ title: '二分查找' }]);
    const created = await createExport(s.ctx, { scope: 'all' }, s.schedule, s.ports);
    await s.flush();
    const fresh = await getExport(s.ctx, created.id, s.ports);
    expect(fresh.status).toBe('succeeded');
    expect(fresh.download_url).toContain('https://storage.local/exports/');
    const buf = s.storage.objects.get(`${UID}/${created.id}.zip`);
    expect(buf).toBeTruthy();
    expect(
      [...unzip(buf!).values()].some((part) => part.toString('utf8').includes('二分查找')),
    ).toBe(true);
    const expires = Date.parse(fresh.expires_at ?? '');
    expect(expires - s.now()).toBe(DAY_MS);

    s.setNow(expires - 1);
    const still = await getExport(s.ctx, created.id, s.ports);
    expect(still.status).toBe('succeeded');
    expect(still.download_url).toBeTruthy();

    s.setNow(expires + 1);
    let caught: unknown;
    try {
      await getExport(s.ctx, created.id, s.ports);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(HttpError);
    const err = caught as HttpError;
    expect(err).toMatchObject({ status: 410, code: 'GONE' });
    const resolved = resolveError(
      { code: err.code, message: err.message, details: err.details },
      'export',
    );
    expect(resolved.key).toBe('export.link_expired');
    expect(resolved.text).toBe('导出链接已过期');
  });

  it('AC-14-5 当天第 6 次导出被拒绝', async () => {
    const s = setup();
    await seedSpace(s.ctx.repo, '笔记', '算法', [{ title: '有条目' }]);
    expect((await s.ctx.repo.getQuotaLimits(UID)).export_daily).toBe(5);
    for (let n = 0; n < 5; n += 1) {
      const created = await createExport(s.ctx, { scope: 'all' }, s.schedule, s.ports);
      await s.flush();
      expect((await getExport(s.ctx, created.id, s.ports)).status).toBe('succeeded');
    }
    expect([...s.quota.rows.values()].filter((row) => row.status === 'settled')).toHaveLength(5);
    await expect(createExport(s.ctx, { scope: 'all' }, s.schedule, s.ports)).rejects.toMatchObject({
      status: 429,
      code: 'QUOTA_EXCEEDED',
      details: {
        key: 'export_daily',
        limit: 5,
        remaining: 0,
        reset_at: '2026-10-28T16:00:00.000Z',
      },
    });
    expect(s.jobs.rows.size).toBe(5);
    expect(s.storage.objects.size).toBe(5);
  });

  it('AC-G-11 重名标题生成「标题(2).md」；第 11 个标签、第 11 条要点、第 51 个分类见 web/tests/server/kb/ac-g11-length.test.ts', async () => {
    const s = setup();
    await seedSpace(s.ctx.repo, '笔记', '算法', [
      { title: '标题', content: '第一篇正文' },
      { title: '标题', content: '第二篇正文' },
    ]);
    const files = await succeededZip(s);
    const bases = [...files.keys()].map((name) => name.slice(name.lastIndexOf('/') + 1)).sort();
    expect(bases).toEqual(['标题(2).md', '标题.md']);
    const text = [...files.values()].map((buf) => buf.toString('utf8')).join('\n');
    expect(text).toContain('第一篇正文');
    expect(text).toContain('第二篇正文');
  });
});
