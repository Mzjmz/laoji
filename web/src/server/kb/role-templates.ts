import templates from '@/shared/role-templates.json';
import type { RoleKey } from './repo/types';

/** 引导岗位模板（FE2-疑问裁定 #11）：前后端共用 web/src/shared/role-templates.json，卡面数字取数组长度。 */
export interface RoleTemplate {
  role_key: RoleKey;
  name: string;
  categories: string[];
}
export const ROLE_TEMPLATES: readonly RoleTemplate[] = templates.roles as RoleTemplate[];
export function roleTemplate(key: RoleKey): RoleTemplate | undefined {
  return ROLE_TEMPLATES.find((t) => t.role_key === key);
}
