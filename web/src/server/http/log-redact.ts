// phone / email / resume_text / jd_text / content / prompt 风格的键丢掉。
// 手机、邮箱，以及长过 64 字的字符串整段丢掉，不截断。其余值原样保留。
const STYLES = ['phone', 'email', 'resume_text', 'jd_text', 'content', 'prompt'] as const;
export const LOG_TEXT_MAX = 64;

const PHONE = /(?<![\dA-Za-z])(?:\+?86[\s-]?)?1[3-9]\d(?:[\s-]?\d){8}(?![\dA-Za-z])/;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/;

export function isForbiddenLogField(name: string): boolean {
  const snake = name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[\s-]+/g, '_')
    .toLowerCase()
    .replace(/^mobile$/, 'phone')
    .replace(/^mobile_/, 'phone_')
    .replace(/_mobile$/, '_phone');
  return STYLES.some(
    (style) => snake === style || snake.startsWith(`${style}_`) || snake.endsWith(`_${style}`),
  );
}

export function isSensitiveLogValue(value: string): boolean {
  if (PHONE.test(value) || EMAIL.test(value)) return true;
  return [...value].length > LOG_TEXT_MAX;
}

export function scrubLogRecord(
  fields: Record<string, unknown>,
): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (isForbiddenLogField(key)) continue;
    if (typeof value === 'string') {
      if (isSensitiveLogValue(value)) continue;
      out[key] = value;
      continue;
    }
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
    else if (typeof value === 'boolean' || value === null) out[key] = value;
  }
  return out;
}
