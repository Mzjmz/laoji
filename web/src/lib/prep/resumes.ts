/** 本会话里上传成功的简历。列表不走 /config/public，配置只给份数上限。 */
export interface KnownResume {
  id: string;
  filename: string;
}

const items: KnownResume[] = [];

export const resumeLibrary = {
  list(): KnownResume[] {
    return items.slice();
  },
  note(file: { id?: string | null; filename?: string | null; purpose?: string | null }) {
    if (file.purpose && file.purpose !== 'resume') return;
    if (!file.id) return;
    if (items.some((row) => row.id === file.id)) return;
    items.push({ id: file.id, filename: file.filename || '简历' });
  },
  forget(id: string) {
    const at = items.findIndex((row) => row.id === id);
    if (at >= 0) items.splice(at, 1);
  },
  reset() {
    items.length = 0;
  },
  count() {
    return items.length;
  },
};
