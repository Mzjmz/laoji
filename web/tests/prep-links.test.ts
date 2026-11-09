import { describe, expect, it } from 'vitest';
import { checklistEntryHref, prepMatchReturnHref } from '@/lib/prep/links';

function queryOf(href: string) {
  return new URL(href, 'http://local').searchParams;
}

describe('checklistEntryHref', () => {
  it('只带 job_card_id、checklist_item_id 和非空 target_category_id', () => {
    const q = queryOf(
      checklistEntryHref('card-1', { id: 'item-1', target_category_id: 'cat-1' }),
    );
    expect(q.get('job_card_id')).toBe('card-1');
    expect(q.get('checklist_item_id')).toBe('item-1');
    expect(q.get('target_category_id')).toBe('cat-1');
    expect(q.get('space_id')).toBeNull();
    expect(q.get('category_id')).toBeNull();
  });

  it('空的 target_category_id 和缺失的清单项 id 不写入', () => {
    for (const target of [null, undefined, '', '  ']) {
      const q = queryOf(checklistEntryHref('card-1', { target_category_id: target }));
      expect(q.get('job_card_id')).toBe('card-1');
      expect(q.get('target_category_id')).toBeNull();
      expect(q.get('checklist_item_id')).toBeNull();
      expect(q.get('space_id')).toBeNull();
      expect(q.get('category_id')).toBeNull();
    }
  });

  it('回到匹配页仍只带岗位卡和清单项', () => {
    expect(prepMatchReturnHref('card-1', 'item-1')).toBe(
      '/prep/match?job_card_id=card-1&checklist_item_id=item-1',
    );
  });
});
