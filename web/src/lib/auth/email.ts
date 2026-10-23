/** F01 邮箱规则（PRD §2.1）：去首尾空格并转小写；格式不合法前端拦截（auth.email_invalid），不发请求。 */
export const EMAIL_MAX = 100; // openapi sendOtp.email maxLength
const RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const normalizeEmail = (raw: string) => raw.trim().toLowerCase();
export const isValidEmail = (raw: string) => {
  const e = normalizeEmail(raw);
  return e.length > 0 && e.length <= EMAIL_MAX && RE.test(e);
};
export const isValidCode = (raw: string) => /^[0-9]{6}$/.test(raw.trim());
