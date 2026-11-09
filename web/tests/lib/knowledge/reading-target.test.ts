import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/errors';

vi.mock('@/lib/knowledge/api', () => ({
  listSpaces: vi.fn(),
  listCategories: vi.fn(),
  createCategory: vi.fn(),
}));

import { createCategory, listCategories, listSpaces } from '@/lib/knowledge/api';
import { readingTargetName, resolveReadingTarget } from '@/lib/knowledge/reading-target';

const spaces = vi.mocked(listSpaces);
const categories = vi.mocked(listCategories);
const create = vi.mocked(createCategory);

const space = { id: 'space-r', name: '读书', type: 'reading' as const, is_system: true };
const conflict = () => new ApiError(409, { code: 'CONFLICT_NAME_EXISTS', message: '名称已存在' });

beforeEach(() => {
  spaces.mockReset();
  categories.mockReset();
  create.mockReset();
  spaces.mockResolvedValue([space]);
});

describe('readingTargetName', () => {
  it('空书名用会话标题，再空用读书笔记，超长截到 20 个码点', () => {
    expect(readingTargetName(' 边界札记 ', '别的')).toBe('边界札记');
    expect(readingTargetName('  ', ' 会话标题 ')).toBe('会话标题');
    expect(readingTargetName(null, null)).toBe('读书笔记');
    expect(readingTargetName('书'.repeat(21), '不用')).toBe('书'.repeat(20));
  });
});

describe('resolveReadingTarget', () => {
  it('同名分类直接复用，不创建', async () => {
    categories.mockResolvedValue([{ id: 'cat-1', space_id: 'space-r', name: '边界札记' }]);
    await expect(resolveReadingTarget('边界札记')).resolves.toEqual({
      space_id: 'space-r',
      category_id: 'cat-1',
    });
    expect(create).not.toHaveBeenCalled();
  });

  it('没有同名分类时创建', async () => {
    categories.mockResolvedValue([]);
    create.mockResolvedValue({ id: 'cat-new', space_id: 'space-r', name: '边界札记' });
    await expect(resolveReadingTarget('边界札记')).resolves.toEqual({
      space_id: 'space-r',
      category_id: 'cat-new',
    });
    expect(create).toHaveBeenCalledWith('space-r', '边界札记');
  });

  it('创建遇到 409 后再列一次，用已经存在的同名分类', async () => {
    categories
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 'cat-race', space_id: 'space-r', name: '边界札记' }]);
    create.mockRejectedValue(conflict());
    await expect(resolveReadingTarget('边界札记')).resolves.toEqual({
      space_id: 'space-r',
      category_id: 'cat-race',
    });
    expect(categories).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenCalledOnce();
  });

  it('409 之后仍然没有同名分类时，把原来的错误抛回去', async () => {
    const err = new ApiError(409, {
      code: 'LIMIT_EXCEEDED',
      message: '满了',
      details: { resource: 'category', limit: 50 },
    });
    categories.mockResolvedValue([]);
    create.mockRejectedValue(err);
    await expect(resolveReadingTarget('边界札记')).rejects.toBe(err);
  });

  it('只认系统读书空间；空书名落到读书笔记', async () => {
    spaces.mockResolvedValue([
      { id: 'a', type: 'reading', is_system: false },
      { id: 'b', type: 'role', is_system: true },
    ]);
    await expect(resolveReadingTarget('边界札记')).rejects.toThrow('reading space missing');
    spaces.mockResolvedValue([space]);
    categories.mockResolvedValue([]);
    create.mockResolvedValue({ id: 'cat-note', space_id: 'space-r', name: '读书笔记' });
    await resolveReadingTarget('  ', '  ');
    expect(create).toHaveBeenCalledWith('space-r', '读书笔记');
  });
});
