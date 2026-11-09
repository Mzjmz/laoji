import { idChecksumOk, maskPiiPlaceholders } from '@/server/resume/redact';

// phone / email / resume_text / jd_text / content / prompt 风格的键丢掉。
// 手机、邮箱、校验通过的身份证，以及长过 64 字的字符串整段丢掉，不截断。其余值原样保留。

const STYLES = ['phone', 'email', 'resume_text', 'jd_text', 'content', 'prompt'] as const;
export const LOG_TEXT_MAX = 64;

const PHONE = /(?<![\dA-Za-z])(?:\+?86[\s-]?)?1[3-9]\d(?:[\s-]?\d){8}(?![\dA-Za-z])/;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/;
const IDCARD_SRC =
  '(?<![\\dA-Za-z])[1-9]\\d{5}(?:18|19|20)\\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01])\\d{3}[\\dXx](?![\\dA-Za-z])';

/** 与简历兜底 residual() 相同：NFKC，去掉数字间空白和短横，再按校验位判断。 */
function hasIdCard(value: string): boolean {
  const folded = value.normalize('NFKC').replace(/(?<=\d)[\s\-‐‑‒–—−]+(?=\d)/g, '');
  return (folded.match(new RegExp(IDCARD_SRC, 'g')) ?? []).some((id) => idChecksumOk(id));
}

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
  if (PHONE.test(value) || EMAIL.test(value) || hasIdCard(value)) return true;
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

/**
 * 原因行里的邮箱、手机、证件号换成占位符，Bearer 令牌换成 [token]。
 * 不按 64 字丢掉整段；调用方再截到 200 字。折叠后仍像证件号的整段换成 [redacted]。
 */
export function redactLogText(value: string): string {
  const withoutToken = value.replace(/\bBearer\s+\S+/gi, '[token]');
  const masked = maskPiiPlaceholders(withoutToken);
  if (hasIdCard(masked) || PHONE.test(masked) || EMAIL.test(masked)) return '[redacted]';
  return masked;
}
