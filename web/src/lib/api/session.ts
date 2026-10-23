/**
 * 会话（openapi /auth/refresh 说明，FE2-疑问裁定 C28）：refresh token 在 httpOnly cookie（BFF 写），
 * 浏览器 JS 只在内存里持有 access token，不写 localStorage。
 */
let accessToken: string | null = null;
let expiredHandler: (() => void) | null = null;
export const getAccessToken = () => accessToken;
export const setAccessToken = (t: string | null | undefined) => {
  accessToken = t ?? null;
};
export const clearAccessToken = () => {
  accessToken = null;
};
/** 刷新失败时调用（由 Providers 注册：toast common.session_expired + 跳 /login）。 */
export const onSessionExpired = (fn: (() => void) | null) => {
  expiredHandler = fn;
};
export const notifySessionExpired = () => expiredHandler?.();
