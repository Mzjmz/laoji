/**
 * 读书沉淀确认前，解析系统读书空间和同名分类。
 * 整理结果不带 space_id / category_id，确认接口却要求 category_id。
 */
import { CATEGORY_NAME_MAX } from '@/lib/code-point-length';
import { ApiError } from '@/lib/errors';
import { createCategory, listCategories, listSpaces } from '@/lib/knowledge/api';

/** 没有书名、也没有会话标题时的分类名。数据标签，不是界面文案。 */
const READING_NOTE = '读书笔记';

function clip(name: string): string {
  return [...name].slice(0, CATEGORY_NAME_MAX).join('');
}

/** 书名，空则会话标题，再空则「读书笔记」。分类名最多 20 个码点。 */
export function readingTargetName(bookTitle?: string | null, sessionTitle?: string | null): string {
  const book = bookTitle?.trim() ?? '';
  if (book) return clip(book);
  const session = sessionTitle?.trim() ?? '';
  if (session) return clip(session);
  return READING_NOTE;
}

export async function resolveReadingTarget(
  bookTitle?: string | null,
  sessionTitle?: string | null,
): Promise<{ space_id: string; category_id: string }> {
  const name = readingTargetName(bookTitle, sessionTitle);
  const space = (await listSpaces()).find((s) => s.type === 'reading' && s.is_system && s.id);
  if (!space?.id) throw new Error('reading space missing');
  const findNamed = async () => {
    const cats = await listCategories(space.id!);
    return cats.find((c) => c.name === name && c.id);
  };
  const existing = await findNamed();
  if (existing?.id) return { space_id: space.id, category_id: existing.id };
  try {
    const created = await createCategory(space.id, name);
    if (!created.id) throw new Error('category missing');
    return { space_id: space.id, category_id: created.id };
  } catch (e) {
    // 并发创建会 409。再列一次，用已经存在的同名分类。
    if (e instanceof ApiError && e.status === 409) {
      const again = await findNamed();
      if (again?.id) return { space_id: space.id, category_id: again.id };
    }
    throw e;
  }
}
