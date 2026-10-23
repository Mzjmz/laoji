import { describe, expect, it } from 'vitest';
import { findRoleTemplate } from '@/lib/auth/role-templates';

describe('预置岗位模板', () => {
  it('三个一期岗位有中文名，未知 key 没有模板', () => {
    expect(findRoleTemplate('bigdata')?.name).toBe('大数据开发');
    expect(findRoleTemplate('data_dev')?.name).toBe('数据开发');
    expect(findRoleTemplate('dw')?.name).toBe('数据仓库');
    expect(findRoleTemplate('other')).toBeUndefined();
  });
});
