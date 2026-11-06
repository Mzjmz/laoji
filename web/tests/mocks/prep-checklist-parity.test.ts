/**
 * PATCH /job-cards/{id}/checklist 的 MSW 校验与 server itemsOf（checklist.ts:199-210）对齐。
 * 合法勾选仍整表写回。不改服务端，不改组件。
 */
import { describe, expect, it } from 'vitest';
import { request } from '@/lib/api/client';
import { ApiError } from '@/lib/errors';
import { PREP_CATEGORY_ID } from '@/lib/prep/links';
import type { PrepCard, PrepChecklistItem } from '@/lib/prep/types';
import { mockPrep } from '@/mocks/fe-a-prep';

const SEEDED: PrepChecklistItem[] = [
  {
    id: 'c1',
    text: '补一条 Hive 分区笔记',
    done: false,
    target_category_id: PREP_CATEGORY_ID,
  },
  { id: 'c2', text: '整理 Spark 调优要点', done: true, target_category_id: null },
];

function seedCard() {
  const card = mockPrep.seed({ plan: { checklist: SEEDED.map((item) => ({ ...item })) } });
  return card.id!;
}

function row(id: string, done: boolean, text = '一条') {
  return { id, text, done };
}

async function patch(id: string, items: unknown) {
  return request<PrepCard>('patch', '/job-cards/{jobCardId}/checklist', {
    params: { jobCardId: id },
    body: { items },
  });
}

async function saved(id: string) {
  const card = await request<PrepCard>('get', '/job-cards/{jobCardId}', {
    params: { jobCardId: id },
  });
  return card.plan?.checklist ?? [];
}

async function rejected(id: string, items: unknown) {
  try {
    await patch(id, items);
  } catch (e) {
    if (e instanceof ApiError) return e;
    throw e;
  }
  throw new Error('expected VALIDATION_ERROR');
}

describe('MSW checklist PATCH 与 server itemsOf 对齐', () => {
  it('合法勾选整表写回，布尔 done 与文案、分类保持', async () => {
    const id = seedCard();
    const next = await patch(id, [
      { ...SEEDED[0], done: true },
      { ...SEEDED[1], done: false },
    ]);
    expect(next.plan?.checklist).toEqual([
      { ...SEEDED[0], done: true },
      { ...SEEDED[1], done: false },
    ]);
    const again = await patch(id, SEEDED);
    expect(again.plan?.checklist).toEqual(SEEDED);
  });

  it('超过 50 条返回 400 items/max_items_50，正好 50 条可以写入', async () => {
    const id = seedCard();
    const tooMany = Array.from({ length: 51 }, (_, i) => row(`i${i}`, false));
    const rejectedMany = await rejected(id, tooMany);
    expect(rejectedMany.status).toBe(400);
    expect(rejectedMany.code).toBe('VALIDATION_ERROR');
    expect(rejectedMany.details).toEqual({ field: 'items', reason: 'max_items_50' });
    expect(await saved(id)).toEqual(SEEDED);

    const fifty = Array.from({ length: 50 }, (_, i) => row(`i${i}`, i % 2 === 0));
    const next = await patch(id, fifty);
    expect(next.plan?.checklist).toHaveLength(50);
    expect(next.plan?.checklist?.[0]).toMatchObject({ id: 'i0', done: true });
    expect(next.plan?.checklist?.[1]).toMatchObject({ id: 'i1', done: false });
  });

  it('trim 后 id 重复返回 400 id/duplicate，已存清单不变', async () => {
    const id = seedCard();
    const dup = await rejected(id, [row('c1', false, '甲'), row(' c1 ', true, '乙')]);
    expect(dup.status).toBe(400);
    expect(dup.details).toEqual({ field: 'id', reason: 'duplicate' });
    expect(await saved(id)).toEqual(SEEDED);

    const same = await rejected(id, [row('c1', true), row('c1', false)]);
    expect(same.details).toEqual({ field: 'id', reason: 'duplicate' });
    expect(await saved(id)).toEqual(SEEDED);
  });

  it('id 先 trim 再写入；trim 后为空返回 400 id/required', async () => {
    const id = seedCard();
    const next = await patch(id, [
      { id: '  c1  ', text: SEEDED[0]!.text, done: true },
      { id: '\tc2\n', text: SEEDED[1]!.text, done: true },
    ]);
    expect(next.plan?.checklist).toEqual([
      { ...SEEDED[0], done: true },
      { ...SEEDED[1], done: true },
    ]);

    for (const blank of ['', '   ', '\n\t', 1, null]) {
      const fresh = seedCard();
      const bad = await rejected(fresh, [{ id: blank, text: '空', done: true }, SEEDED[1]]);
      expect(bad.status).toBe(400);
      expect(bad.details).toEqual({ field: 'id', reason: 'required' });
      expect(await saved(fresh)).toEqual(SEEDED);
    }

    const missing = seedCard();
    const noId = await rejected(missing, [{ text: '没有 id', done: true }]);
    expect(noId.details).toEqual({ field: 'id', reason: 'required' });
    expect(await saved(missing)).toEqual(SEEDED);
  });

  it('items 不是数组、条目不是对象时返回 400，已存清单不变', async () => {
    const id = seedCard();
    const notArray = await rejected(id, { id: 'c1' });
    expect(notArray.status).toBe(400);
    expect(notArray.code).toBe('VALIDATION_ERROR');
    expect(notArray.details).toEqual({ field: 'items', reason: 'must_be_array' });
    const notObject = await rejected(id, [null]);
    expect(notObject.details).toEqual({ field: 'id', reason: 'must_be_object' });
    const nested = await rejected(id, [['c1']]);
    expect(nested.details).toEqual({ field: 'id', reason: 'must_be_object' });
    expect(await saved(id)).toEqual(SEEDED);
  });

  it('done 不是布尔返回 400 done/must_be_boolean；缺省记为未勾选', async () => {
    const id = seedCard();
    for (const done of [1, 'true', null]) {
      const bad = await rejected(id, [{ id: 'c1', text: SEEDED[0]!.text, done }, SEEDED[1]]);
      expect(bad.status).toBe(400);
      expect(bad.details).toEqual({ field: 'done', reason: 'must_be_boolean' });
    }
    expect(await saved(id)).toEqual(SEEDED);

    const next = await patch(id, [
      { id: 'c1', text: SEEDED[0]!.text },
      { id: 'c2', text: SEEDED[1]!.text, done: false },
    ]);
    expect(next.plan?.checklist?.[0]).toMatchObject({
      id: 'c1',
      done: false,
      text: SEEDED[0]!.text,
      target_category_id: PREP_CATEGORY_ID,
    });
    expect(next.plan?.checklist?.[1]).toMatchObject({ id: 'c2', done: false });
  });
});
