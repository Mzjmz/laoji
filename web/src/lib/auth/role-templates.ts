/**
 * 一期预置岗位（PRD F03）。FE-2 引导 mock 用 findRoleTemplate 校验 roles。
 * key 对齐 openapi RoleKey。
 */
export interface RoleTemplate {
  key: 'bigdata' | 'data_dev' | 'dw';
  name: string;
}

const TEMPLATES: readonly RoleTemplate[] = [
  { key: 'bigdata', name: '大数据开发' },
  { key: 'data_dev', name: '数据开发' },
  { key: 'dw', name: '数据仓库' },
];

export function findRoleTemplate(key: string): RoleTemplate | undefined {
  return TEMPLATES.find((t) => t.key === key);
}
