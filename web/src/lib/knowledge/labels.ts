/** 条目展示用标签（P04 列表 / P05 详情） */
import type { Difficulty, Entry } from './api';

export const DIFFICULTY_LABEL: Record<Difficulty, string> = {
  junior: '初级',
  mid: '中级',
  senior: '高级',
};
export const SOURCE_LABEL: Record<NonNullable<Entry['source_type']>, string> = {
  manual: '手写',
  paste: '粘贴',
  file: '文件',
  ai: 'AI 生成',
  reading: '读书',
  interview: '面试',
};
const pad = (n: number) => String(n).padStart(2, '0');
/** 列表日期 MM-DD（本地时区） */
export const mmdd = (iso?: string) => {
  if (!iso) return '';
  const d = new Date(iso);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
/** 自动保存时间 HH:mm */
export const hhmm = (ms: number) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
/** S11：向量完成前 / 失败时的提示；done 返回 null */
export const indexHint = (s?: Entry['embedding_status']) =>
  s === 'pending' ? '索引中 · 约 1 分钟' : s === 'failed' ? '语义索引失败，可关键词检索' : null;
