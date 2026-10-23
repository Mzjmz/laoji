/**
 * FE-B 本线文案（不在生成物 error-map.ts 里；裁定：config.load_failed 不进生成物）。
 * 等 PRD 附录 F 收录后改用 FE-A 的 t() / ErrorText，并删掉这里的同名 key。
 */
export const LOCAL_COPY = {
  'config.load_failed': '登录配置加载失败，请重试',
} as const;
export type LocalCopyKey = keyof typeof LOCAL_COPY;
