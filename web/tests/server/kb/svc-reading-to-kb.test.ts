/**
 * Q30-04：reading_to_kb。
 * confirmOrganize 在 type=reading_to_entry 成功时写一条，props 只有 entry_count。
 * organize / split 不写。失败不写。埋点失败不影响入库。
 */
import { describe, expect, it, vi } from 'vitest';
import { EVENT_WHITELIST, filterEventProps } from '@/server/kb/events/whitelist';
import type { OrganizeTaskType, TaskStatus } from '@/server/kb/repo/types';
import { confirmOrganize } from '@/server/kb/services/organize';
import { UID, err, memCtx } from './helpers';

const SECRET = 'ZSECRETZ读书正文';

function events(ctx: ReturnType<typeof memCtx>, name: string) {
  return ctx.repo.events.filter((event) => event.name === name);
}

async function place(ctx: ReturnType<typeof memCtx>) {
  const space = await ctx.repo.insertSpace({
    user_id: UID,
    name: '读书',
    type: 'reading',
    role_key: null,
    description: null,
    icon: null,
    sort: 0,
    is_system: true,
  });
  return ctx.repo.insertCategory({
    user_id: UID,
    space_id: space.id,
    parent_id: null,
    name: '摘录',
    sort: 0,
  });
}

async function task(
  ctx: ReturnType<typeof memCtx>,
  type: OrganizeTaskType,
  itemCount: number,
  status: TaskStatus = 'succeeded',
) {
  const row = await ctx.repo.insertOrganizeTask({
    user_id: UID,
    type,
    input_ref: {},
    output: {
      original_text: SECRET,
      items: Array.from({ length: itemCount }, (_, i) => ({ title: `候选${i}` })),
      duplicates: [],
    },
    model: null,
  });
  row.status = status;
  return row;
}

function items(categoryId: string, n: number) {
  return Array.from({ length: n }, (_, i) => ({
    title: `${SECRET}-${i}`,
    content_md: SECRET,
    category_id: categoryId,
  }));
}

describe('reading_to_kb', () => {
  it('确认 n 条时 entry_count=n，props 恰为白名单字段', async () => {
    expect([...EVENT_WHITELIST.reading_to_kb.props]).toEqual(['entry_count']);
    expect(EVENT_WHITELIST.reading_to_kb.source).toBe('server');
    expect(
      filterEventProps(
        'reading_to_kb',
        { entry_count: 2, title: SECRET, content_md: SECRET, source_type: 'reading' },
        'server',
      ),
    ).toEqual({ entry_count: 2 });
    expect(filterEventProps('reading_to_kb', { entry_count: 2 }, 'client')).toBeNull();

    const ctx = memCtx();
    const category = await place(ctx);
    const reading = await task(ctx, 'reading_to_entry', 3);
    ctx.repo.events.length = 0;
    const saved = await confirmOrganize(ctx, reading.id, { items: items(category.id, 2) });
    expect(saved).toHaveLength(2);
    expect(saved.every((entry) => entry.source_type === 'reading')).toBe(true);
    expect(events(ctx, 'reading_to_kb')).toEqual([
      expect.objectContaining({
        user_id: UID,
        name: 'reading_to_kb',
        props: { entry_count: 2 },
      }),
    ]);
    expect(Object.keys(events(ctx, 'reading_to_kb')[0]!.props)).toEqual(['entry_count']);
    expect(JSON.stringify(events(ctx, 'reading_to_kb'))).not.toContain(SECRET);
    expect(events(ctx, 'entry_confirm')[0]?.props).toMatchObject({
      source_type: 'reading',
      confirmed_count: 2,
      success: true,
    });

    const one = await task(ctx, 'reading_to_entry', 1);
    const single = await confirmOrganize(ctx, one.id, { items: items(category.id, 1) });
    expect(single).toHaveLength(1);
    expect(events(ctx, 'reading_to_kb').map((event) => event.props)).toEqual([
      { entry_count: 2 },
      { entry_count: 1 },
    ]);
  });

  it('organize 与 split 成功不写 reading_to_kb', async () => {
    const ctx = memCtx();
    const category = await place(ctx);
    const organized = await task(ctx, 'organize', 1);
    const split = await task(ctx, 'split', 2);
    ctx.repo.events.length = 0;
    const one = await confirmOrganize(ctx, organized.id, { items: items(category.id, 1) });
    const two = await confirmOrganize(ctx, split.id, { items: items(category.id, 2) });
    expect(one).toHaveLength(1);
    expect(two).toHaveLength(2);
    expect(one[0]?.source_type).toBe('ai');
    expect(two.every((entry) => entry.source_type === 'ai')).toBe(true);
    expect(events(ctx, 'reading_to_kb')).toEqual([]);
    expect(events(ctx, 'entry_confirm')).toHaveLength(2);
    expect(ctx.repo.entries).toHaveLength(3);
  });

  it('失败不写 reading_to_kb，再次确认也不再写', async () => {
    const ctx = memCtx();
    const category = await place(ctx);
    const reading = await task(ctx, 'reading_to_entry', 2);
    ctx.repo.events.length = 0;
    const missing = '44444444-4444-4444-8444-444444444444';
    expect((await err(confirmOrganize(ctx, missing, { items: items(category.id, 1) }))).code).toBe(
      'NOT_FOUND',
    );
    const pending = await task(ctx, 'reading_to_entry', 1, 'queued');
    expect(
      (await err(confirmOrganize(ctx, pending.id, { items: items(category.id, 1) }))).code,
    ).toBe('STATE_CONFLICT');
    expect((await err(confirmOrganize(ctx, reading.id, { items: [] }))).code).toBe(
      'VALIDATION_ERROR',
    );
    ctx.repo.entriesMax = 1;
    expect(
      (await err(confirmOrganize(ctx, reading.id, { items: items(category.id, 2) }))).code,
    ).toBe('LIMIT_EXCEEDED');
    expect(events(ctx, 'reading_to_kb')).toEqual([]);
    expect(ctx.repo.entries).toHaveLength(0);

    ctx.repo.entriesMax = null;
    await confirmOrganize(ctx, reading.id, { items: items(category.id, 1) });
    expect(events(ctx, 'reading_to_kb').map((event) => event.props)).toEqual([{ entry_count: 1 }]);
    expect(
      (await err(confirmOrganize(ctx, reading.id, { items: items(category.id, 1) }))).details,
    ).toMatchObject({ reason: 'already_confirmed' });
    expect(events(ctx, 'reading_to_kb')).toHaveLength(1);

    const raced = await task(ctx, 'reading_to_entry', 1);
    vi.spyOn(ctx.repo, 'markOrganizeConfirmed').mockResolvedValue(false);
    expect((await err(confirmOrganize(ctx, raced.id, { items: items(category.id, 1) }))).code).toBe(
      'STATE_CONFLICT',
    );
    expect(events(ctx, 'reading_to_kb')).toHaveLength(1);
  });

  it('埋点写入失败仍返回已入库的条目', async () => {
    const ctx = memCtx();
    const category = await place(ctx);
    const reading = await task(ctx, 'reading_to_entry', 2);
    vi.spyOn(ctx.repo, 'insertEvents').mockRejectedValue(new Error(`event down ${SECRET}`));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const saved = await confirmOrganize(ctx, reading.id, { items: items(category.id, 2) });
    expect(saved.map((entry) => entry.title)).toEqual([`${SECRET}-0`, `${SECRET}-1`]);
    expect(saved.every((entry) => entry.source_type === 'reading')).toBe(true);
    expect(ctx.repo.entries).toHaveLength(2);
    expect(ctx.repo.tasks.find((item) => item.id === reading.id)?.output.confirmed).toBe(true);
    expect(ctx.repo.events).toEqual([]);
    expect(JSON.stringify(ctx.repo.entries.map((entry) => entry.title))).toContain(SECRET);
  });
});
