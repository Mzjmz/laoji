/**
 * Unicode 码点个数。与 server/http/validate.ts 的 `[...s].length` 同一规则
 * （不按 UTF-16 码元，也不按字素簇）。客户端不引用 server。
 */
export function codePointLength(value: string): number {
  return [...value].length;
}

/** 空间名、分类名。createSpace / createCategory 的 str max。 */
export const SPACE_NAME_MAX = 20;
export const CATEGORY_NAME_MAX = 20;
/** 条目标题、要点每条。parseEntryInput 的 str / strArray max。 */
export const ENTRY_TITLE_MAX = 100;
export const KEY_POINT_MAX = 100;
/** 昵称。updateMe 的 str max。 */
export const NICKNAME_MAX = 20;
