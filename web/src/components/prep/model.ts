export const CARD_KEY = 'laoji.prep.card';

export const LEVEL = { mastered: '已掌握', partial: '部分', gap: '缺口' } as const;
export const TRACK = {
  tech_expert: '技术专家线',
  biz_expert: '业务专家线',
  general: '行业通用线',
} as const;
export const STEPS = ['岗位解析', '面试押题', '面试辅助', '模拟面试', '面试复盘'] as const;
export const EVIDENCE = { resume: '简历', entry: '条目', self: '自述' } as const;

export function remember(id: string | null) {
  if (typeof sessionStorage === 'undefined') return;
  if (id) sessionStorage.setItem(CARD_KEY, id);
  else sessionStorage.removeItem(CARD_KEY);
}

export function remembered() {
  if (typeof sessionStorage === 'undefined') return null;
  return sessionStorage.getItem(CARD_KEY);
}
