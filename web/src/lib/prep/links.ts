/** 与 fixtures 里的系统空间一致。P06 尚未由别的线交付，预填走这个查询串。 */
export const PREP_SPACE_ID = '00000000-0000-4000-8000-000000000001';
export const PREP_CATEGORY_ID = '00000000-0000-4000-8000-0000000000a1';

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
