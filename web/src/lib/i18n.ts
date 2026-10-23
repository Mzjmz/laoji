import { COPY, type CopyKey } from './generated/error-map';
export type { CopyKey };
/** 文案表（PRD 附录 F，生成物）。插值占位：{X} {n} {q} {功能} {ext} 等，缺参保留原占位。 */
export function t(key: CopyKey, vars: Record<string, string | number> = {}): string {
  const s = (COPY[key] as string | undefined) ?? COPY['common.error'];
  return s.replace(/\{([^}]+)\}/g, (m, v: string) => (v in vars ? String(vars[v]) : m));
}
export const hasKey = (k: string): k is CopyKey => k in COPY;
