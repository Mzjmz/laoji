import 'server-only';
// BE-6 文本解析：md/txt 按 UTF-8 解码；PDF 用 unpdf 只抽文本（图片丢弃）
import { extractText, getDocumentProxy } from 'unpdf';
import { ParseError, type TextParser } from './ports';

export const textParser: TextParser = {
  async parse(body, mime) {
    if (mime !== 'application/pdf') {
      try {
        return { text: new TextDecoder('utf-8', { fatal: true }).decode(body), pageCount: 1 };
      } catch {
        throw new ParseError('corrupt');
      }
    }
    try {
      const pdf = await getDocumentProxy(new Uint8Array(body));
      const { totalPages, text } = await extractText(pdf, { mergePages: true });
      return { text, pageCount: totalPages };
    } catch {
      throw new ParseError('corrupt');
    }
  },
};
