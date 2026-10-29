/** 登录后去向（AC-01-7/8、AC-03-2）。路由常量集中在此，FE-1 若出全局路由表再合并。 */
export const ROUTES = {
  login: '/login',
  onboarding: '/onboarding',
  knowledge: '/knowledge',
} as const;

const DECODE_ROUNDS = 5;

/** ASCII 控制符、DEL，以及行分隔符。 */
const hasControl = (value: string) => {
  for (const ch of value) {
    const c = ch.codePointAt(0) ?? 0;
    if (c <= 0x1f || c === 0x7f || c === 0x2028 || c === 0x2029) return true;
  }
  return false;
};

/**
 * 站内路径：必须以单个 `/` 开头。
 * 拒绝协议相对（`//`）、反斜杠（`/\`）、`http(s):`、`javascript:`、控制字符、`/login` 前缀。
 */
const isSafeInternal = (value: string) => {
  if (value.length === 0 || value[0] !== '/') return false;
  const second = value[1];
  if (second === '/' || second === '\\') return false;
  if (value.includes('\\')) return false;
  if (hasControl(value)) return false;
  if (/https?:/i.test(value) || /javascript:/i.test(value)) return false;
  const pathOnly = value.split(/[?#]/, 1)[0] ?? '';
  if (pathOnly.toLowerCase().startsWith('/login')) return false;
  return true;
};

/** 逐轮解码。某一轮不是合法百分号编码则整段拒绝。没有 `%HH` 时停止，避免把字面 `%` 再解一次。 */
const decodeRounds = (raw: string): string[] | null => {
  const forms = [raw];
  let current = raw;
  for (let i = 0; i < DECODE_ROUNDS; i++) {
    if (!/%[0-9a-fA-F]{2}/.test(current)) break;
    let next: string;
    try {
      next = decodeURIComponent(current);
    } catch {
      return null;
    }
    if (next === current) break;
    forms.push(next);
    current = next;
  }
  return forms;
};

/**
 * 回跳只收站内路径。原始串和每一轮解码都要过同一套判定。
 * 不合格返回 null，调用方回默认页。
 */
export const safeNext = (raw: string | null | undefined): string | null => {
  if (raw == null || raw === '') return null;
  const forms = decodeRounds(raw);
  if (!forms) return null;
  for (const form of forms) {
    if (!isSafeInternal(form)) return null;
  }
  return raw;
};

/** 未登录时跳到 /login，并带上当前 pathname+search。当前地址不合格则裸 /login。 */
export const loginHref = (path: string) => {
  const next = safeNext(path);
  if (!next) return ROUTES.login;
  return `${ROUTES.login}?next=${encodeURIComponent(next)}`;
};

/**
 * 新用户或未引导一律去 /onboarding（AC-01-7 优先于 next）。
 * 老用户且已引导时用 safeNext，不合格回 /knowledge。
 */
export const afterLoginPath = (
  r: { is_new_user: boolean; onboarded: boolean },
  next?: string | null,
) => (r.is_new_user || !r.onboarded ? ROUTES.onboarding : (safeNext(next) ?? ROUTES.knowledge));
