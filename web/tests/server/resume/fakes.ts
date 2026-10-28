import type {
  FileRepo,
  FileStorage,
  TextParser,
  UploadFileRow,
  ResumeRedactEventProps,
} from '@/server/resume/ports';

export function makeFakes(opts: { enabled?: boolean } = {}) {
  const rows = new Map<string, UploadFileRow>();
  const events: Array<{ user_id: string; props: ResumeRedactEventProps }> = [];
  const objects = new Map<string, Uint8Array>();
  let seq = 0;
  const repo: FileRepo = {
    getConfigBool: async () => opts.enabled ?? true,
    insertUploadFile: async (r) => {
      const row = {
        ...r,
        id: `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
        created_at: new Date().toISOString(),
      };
      rows.set(row.id, row);
      return row;
    },
    updateUploadFile: async (_u, id, patch) => {
      const row = { ...rows.get(id)!, ...patch };
      // 模拟 upload_file_redact_chk
      if (
        row.purpose === 'resume' &&
        row.redact_status === 'ok' &&
        !row.resume_deleted_at &&
        (row.extracted_text !== null || row.resume_text_redacted === null)
      )
        throw new Error('upload_file_redact_chk');
      rows.set(id, row);
      return row;
    },
    getUploadFile: async (u, id) => (rows.get(id)?.user_id === u ? rows.get(id)! : null),
    deleteUploadFileRow: async (_u, id) => void rows.delete(id),
    resumeDelete: async (u, id) => {
      const r = rows.get(id);
      if (!r || r.user_id !== u || r.resume_deleted_at) return false;
      rows.set(id, {
        ...r,
        resume_text_redacted: null,
        extracted_text: null,
        resume_deleted_at: 'now',
        file_deleted_at: r.file_deleted_at ?? 'now',
      });
      return true;
    },
    findStalePending: async (cutoff, limit) =>
      [...rows.values()]
        .filter((r) => r.redact_status === 'pending' && r.created_at < cutoff)
        .slice(0, limit),
    findParseFailedOriginals: async (cutoff, limit) =>
      [...rows.values()]
        .filter(
          (r) =>
            !r.file_deleted_at &&
            r.created_at <= cutoff &&
            (r.parse_status === 'failed' || r.parse_status === 'scanned_pdf'),
        )
        .slice(0, limit),
    findRedactOkOriginals: async (cutoff, limit) =>
      [...rows.values()]
        .filter(
          (r) =>
            r.purpose === 'resume' &&
            r.redact_status === 'ok' &&
            !r.file_deleted_at &&
            r.created_at <= cutoff,
        )
        .slice(0, limit),
    insertEvent: async (e) => void events.push({ user_id: e.user_id, props: e.props }),
  };
  const storage: FileStorage = {
    put: async (k, b) => void objects.set(k, b),
    remove: async (k) => void objects.delete(k),
  };
  const parser: TextParser = {
    parse: async (b) => ({ text: new TextDecoder().decode(b), pageCount: 1 }),
  };
  const logs: string[] = [];
  return {
    repo,
    storage,
    parser,
    rows,
    events,
    objects,
    logs,
    sink: (l: string) => void logs.push(l),
  };
}
