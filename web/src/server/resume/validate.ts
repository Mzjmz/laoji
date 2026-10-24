// BE-6 文件类型/大小校验（openapi POST /files：>10MB→413 PAYLOAD_TOO_LARGE，非 md/txt/pdf→415 UNSUPPORTED_FILE_TYPE）
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export type AllowedMime = 'text/markdown' | 'text/plain' | 'application/pdf';
const EXT_MIME: Record<string, AllowedMime> = {
  md: 'text/markdown',
  markdown: 'text/markdown',
  txt: 'text/plain',
  pdf: 'application/pdf',
};

export type ValidateResult =
  | { ok: true; mime: AllowedMime }
  | { ok: false; status: 413; code: 'PAYLOAD_TOO_LARGE' }
  | { ok: false; status: 415; code: 'UNSUPPORTED_FILE_TYPE' };

/** 以扩展名定类型，再用魔数复核（PDF 必须以 %PDF- 开头；文本类不得含 NUL） */
export function validateFile(filename: string, size: number, head: Uint8Array): ValidateResult {
  if (size > MAX_FILE_BYTES) return { ok: false, status: 413, code: 'PAYLOAD_TOO_LARGE' };
  const ext = (filename.split('.').pop() ?? '').toLowerCase();
  const mime = filename.includes('.') ? EXT_MIME[ext] : undefined;
  if (!mime) return { ok: false, status: 415, code: 'UNSUPPORTED_FILE_TYPE' };
  if (mime === 'application/pdf') {
    const magic = String.fromCharCode(...head.slice(0, 5));
    if (magic !== '%PDF-') return { ok: false, status: 415, code: 'UNSUPPORTED_FILE_TYPE' };
  } else if (head.includes(0)) {
    return { ok: false, status: 415, code: 'UNSUPPORTED_FILE_TYPE' };
  }
  return { ok: true, mime };
}
