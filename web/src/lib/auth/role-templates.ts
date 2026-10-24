/**
 * 岗位模板（FE2-疑问裁定 A11）：唯一来源 @/shared/role-templates.json（BE-4 维护，前后端共用）。
 * 卡面「N 个默认分类」一律由 categories.length 得出，不手写数字（AC-03-3）。
 * 读取只在本文件，换来源（如改成接口）只改这里。
 */
import data from '@/shared/role-templates.json';
import type { RoleKey } from './api';

export interface RoleTemplate {
  key: RoleKey;
  name: string;
  /** 卡面副标题，设计稿 P03 原文（JSON 未含，属 UI 文案） */
  subtitle: string;
  categories: string[];
}
interface RoleTemplatesFile {
  version: number | string;
  source?: string;
  roles: { role_key: string; name: string; categories: string[] }[];
  category_notes?: Record<string, Record<string, string>>;
}

const SUBTITLES: Record<RoleKey, string> = {
  bigdata: 'Hadoop / Hive / Spark / Flink…',
  data_dev: 'ETL / 调度 / SQL / 数据质量',
  dw: '建模 / 分层 / 指标 / 治理',
};
const isRoleKey = (k: string): k is RoleKey => k in SUBTITLES;

export function parseRoleTemplates(file: RoleTemplatesFile): RoleTemplate[] {
  return file.roles
    .filter((r) => isRoleKey(r.role_key))
    .map((r) => ({
      key: r.role_key as RoleKey,
      name: r.name,
      subtitle: SUBTITLES[r.role_key as RoleKey],
      categories: [...r.categories],
    }));
}

const ROLES = parseRoleTemplates(data as RoleTemplatesFile);
export const loadRoleTemplates = (): { roles: RoleTemplate[] } => ({ roles: ROLES });
export const findRoleTemplate = (key: string) => ROLES.find((r) => r.key === key);
