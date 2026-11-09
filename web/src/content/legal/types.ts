import type { CopyKey } from '@/lib/i18n';

export interface LegalTable {
  headers: string[];
  rows: string[][];
}

/** 附录 F 已有的句子用 key，渲染时走 t()。其余是协议草稿正文。 */
export type LegalText = string | { key: CopyKey };

export interface LegalSection {
  heading: string;
  paragraphs?: LegalText[];
  table?: LegalTable;
}

export interface LegalDoc {
  title: string;
  lead: string;
  meta: string;
  sections: LegalSection[];
}

export function legalSection(
  heading: string,
  paragraphs: LegalText[],
  table?: LegalTable,
): LegalSection {
  return table ? { heading, table, paragraphs } : { heading, paragraphs };
}
