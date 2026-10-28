/**
 * P14 子导航（附录 A）：账号与用量 / 数据导出 / 协议与隐私 / 关于老己。
 * F14 的 /api/v1/exports 已在主线，数据导出不再隐藏（PM 10-28）。
 */
export const SETTINGS_NAV = [
  { href: '/settings', label: '账号与用量', exact: true },
  { href: '/settings/export', label: '数据导出', exact: false },
  { href: '/settings/legal', label: '协议与隐私', exact: false },
  { href: '/settings/about', label: '关于老己', exact: false },
] as const;

export type SettingsNavItem = (typeof SETTINGS_NAV)[number];

export function isSettingsNavActive(path: string, item: SettingsNavItem): boolean {
  if (item.exact) return path === item.href;
  return path === item.href || path.startsWith(`${item.href}/`);
}
