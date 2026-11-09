/** 从新建笔记回到匹配页。查询串只给回跳，不写入抽屉正文。 */
export function prepMatchReturnHref(jobCardId: string, checklistItemId?: string) {
  const q = new URLSearchParams();
  q.set('job_card_id', jobCardId);
  if (checklistItemId) q.set('checklist_item_id', checklistItemId);
  return `/prep/match?${q.toString()}`;
}

/**
 * 去补笔记。不写 space_id / category_id（真实用户的空间不是夹具 id）。
 * 分类只在 target_category_id 非空时带上，由录入抽屉核对它是否属于最终空间。
 */
export function checklistEntryHref(
  cardId: string,
  item: { id?: string; target_category_id?: string | null },
) {
  const q = new URLSearchParams({ job_card_id: cardId });
  if (item.id) q.set('checklist_item_id', item.id);
  const target = item.target_category_id?.trim() ?? '';
  if (target) q.set('target_category_id', target);
  return `/knowledge/new?${q.toString()}`;
}
