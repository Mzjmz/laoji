/** 与 fixtures 里的系统空间一致。去补笔记打开 /knowledge/new，由录入抽屉预填空间和分类。 */
export const PREP_SPACE_ID = '00000000-0000-4000-8000-000000000001';
export const PREP_CATEGORY_ID = '00000000-0000-4000-8000-0000000000a1';

/** 从新建笔记回到匹配页。查询串只给回跳，不写入抽屉正文。 */
export function prepMatchReturnHref(jobCardId: string, checklistItemId?: string) {
  const q = new URLSearchParams();
  q.set('job_card_id', jobCardId);
  if (checklistItemId) q.set('checklist_item_id', checklistItemId);
  return `/prep/match?${q.toString()}`;
}

export function checklistEntryHref(
  cardId: string,
  item: { id?: string; target_category_id?: string | null },
) {
  const q = new URLSearchParams({
    space_id: PREP_SPACE_ID,
    category_id: item.target_category_id ?? PREP_CATEGORY_ID,
    job_card_id: cardId,
  });
  if (item.id) q.set('checklist_item_id', item.id);
  return `/knowledge/new?${q.toString()}`;
}
