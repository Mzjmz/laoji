/** P14 子导航。F14 未交付时不含「数据导出」（PRD §1.1）。C10a 账号页挂在 /settings。 */
export const SETTINGS_NAV = [
  { href: '/settings', label: '账号与用量', exact: true },
  { href: '/settings/legal', label: '协议与隐私', exact: false },
  { href: '/settings/about', label: '关于老己', exact: false },
] as const;

export type SettingsNavItem = (typeof SETTINGS_NAV)[number];

export function isSettingsNavActive(path: string, item: SettingsNavItem): boolean {
  if (item.exact) return path === item.href;
  return path === item.href || path.startsWith(`${item.href}/`);
}
