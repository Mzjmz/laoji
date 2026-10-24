/**
 * 检索高亮：服务端片段里只认 <mark>…</mark>，其余一律当纯文本（不用 innerHTML，防 XSS，AC-G-7）。
 * 返回 [文本, 是否高亮] 片段。
 */
export function splitMarks(s: string): { text: string; mark: boolean }[] {
  const out: { text: string; mark: boolean }[] = [];
  const re = /<mark>([\s\S]*?)<\/mark>/g;
  let last = 0;
  for (const m of s.matchAll(re)) {
    if (m.index > last) out.push({ text: s.slice(last, m.index), mark: false });
    out.push({ text: m[1]!, mark: true });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ text: s.slice(last), mark: false });
  return out.filter((p) => p.text);
}

export const MATCH_LABEL = {
  keyword: '关键词命中',
  semantic: '语义命中',
  both: '关键词 + 语义',
} as const;
export const MODE_LABEL = {
  hybrid: '混合检索',
  keyword: '关键词检索',
  semantic: '语义检索',
} as const;
