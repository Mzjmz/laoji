/**
 * 岗位卡下拉里的共享简历。
 * 打开表单时用 GET /files?purpose=resume 填充；本会话刚上传的追加在后面；删除后忘掉，过期的列表响应不再加回来。
 */
export interface KnownResume {
  id: string;
  filename: string;
}

const items: KnownResume[] = [];
/** 本会话 note() 过的 id。服务端列表没有它们时仍留在下拉里。 */
const session = new Set<string>();
/** 本会话删掉的 id。后到的列表响应不能把它们加回来。 */
const forgotten = new Set<string>();

export const resumeLibrary = {
  list(): KnownResume[] {
    return items.slice();
  },
  note(file: { id?: string | null; filename?: string | null; purpose?: string | null }) {
    if (file.purpose && file.purpose !== 'resume') return;
    if (!file.id) return;
    forgotten.delete(file.id);
    session.add(file.id);
    if (items.some((row) => row.id === file.id)) return;
    items.push({ id: file.id, filename: file.filename || '简历' });
  },
  /** 用服务端顺序覆盖列表，再把本会话上传、且服务端还没有的简历接在后面。 */
  fill(rows: { id?: string | null; filename?: string | null }[]) {
    const next: KnownResume[] = [];
    for (const row of rows) {
      if (!row.id || forgotten.has(row.id)) continue;
      if (next.some((item) => item.id === row.id)) continue;
      next.push({ id: row.id, filename: row.filename || '简历' });
    }
    for (const row of items) {
      if (!session.has(row.id) || forgotten.has(row.id)) continue;
      if (next.some((item) => item.id === row.id)) continue;
      next.push(row);
    }
    items.length = 0;
    items.push(...next);
  },
  forget(id: string) {
    forgotten.add(id);
    session.delete(id);
    const at = items.findIndex((row) => row.id === id);
    if (at >= 0) items.splice(at, 1);
  },
  reset() {
    items.length = 0;
    session.clear();
    forgotten.clear();
  },
  count() {
    return items.length;
  },
};
