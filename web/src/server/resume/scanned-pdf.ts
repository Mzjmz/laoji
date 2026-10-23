// BE-6 扫描件判定：PDF 有页但抽出的可见文字过少 ⇒ SCANNED_PDF（422）
export const SCANNED_MIN_CHARS_PER_PAGE = 20;

export function isScannedPdf(extractedText: string, pageCount: number): boolean {
  if (pageCount <= 0) return false;
  const visible = extractedText.normalize('NFKC').replace(/\s+/g, '').length;
  return visible < SCANNED_MIN_CHARS_PER_PAGE * pageCount;
}
