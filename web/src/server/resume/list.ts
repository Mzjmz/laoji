import 'server-only';
import { getServiceClient } from '@/server/db/supabase';
import { HttpError } from '@/server/http/respond';
export interface SharedResume {
  id: string;
  filename: string;
  created_at: string;
}
type Row = Record<string, unknown>;

interface DbResult {
  data: Row[] | null;
  error: { code?: string } | null;
}

export interface ResumeListQuery extends PromiseLike<DbResult> {
  select(columns: string): ResumeListQuery;
  eq(column: string, value: string): ResumeListQuery;
  is(column: string, value: null): ResumeListQuery;
  order(column: string, options: { ascending: boolean }): ResumeListQuery;
}

export interface ResumeListDb {
  from(table: string): ResumeListQuery;
}

const LIST_COLUMNS = 'id,filename,created_at';

function unavailable(): never {
  console.error(JSON.stringify({ code: 'INTERNAL_ERROR', op: 'resume_list' }));
  throw new HttpError('INTERNAL_ERROR', '服务暂时不可用，请稍后再试');
}

function toItem(row: Row): SharedResume {
  const id = row.id;
  const filename = row.filename;
  const createdAt = row.created_at;
  if (typeof id !== 'string' || typeof filename !== 'string' || typeof createdAt !== 'string') {
    unavailable();
  }
  return { id, filename, created_at: createdAt };
}

/** purpose=resume、未删除、redact_status=ok，按 created_at 倒序。不读上传开关。 */
export async function listSharedResumes(
  userId: string,
  db: ResumeListDb = getServiceClient() as unknown as ResumeListDb,
): Promise<SharedResume[]> {
  const result = await db
    .from('upload_file')
    .select(LIST_COLUMNS)
    .eq('user_id', userId)
    .eq('purpose', 'resume')
    .eq('redact_status', 'ok')
    .is('resume_deleted_at', null)
    .order('created_at', { ascending: false });
  if (result.error || result.data === null) unavailable();
  return result.data.map(toItem);
}
