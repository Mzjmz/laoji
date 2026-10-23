/** P03 首次引导（F03、AC-03-*）。岗位数据统一从 role-templates 读取。 */
import type { RoleKey } from './api';
import { loadRoleTemplates, type RoleTemplate } from './role-templates';

export const roleOptions = (): readonly RoleTemplate[] => loadRoleTemplates().roles;
export const categoryCount = (r: RoleTemplate) => r.categories.length;

export const toggleRole = (sel: readonly RoleKey[], k: RoleKey): RoleKey[] =>
  sel.includes(k) ? sel.filter((x) => x !== k) : [...sel, k];
/** S28：未选时主按钮置灰并提示 onboarding.need_role。 */
export const canConfirm = (sel: readonly RoleKey[]) => sel.length > 0;
export const confirmLabel = (sel: readonly RoleKey[]) => `进入知识库 · 已选 ${sel.length} 个`;
export const totalCategories = (sel: readonly RoleKey[]) =>
  roleOptions()
    .filter((r) => sel.includes(r.key))
    .reduce((n, r) => n + categoryCount(r), 0);
