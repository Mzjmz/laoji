/** T58-01：POST /organize 与 /confirm 的状态码、code、details 与服务端 organize 单测一致。 */
import { beforeEach, describe, expect, it } from 'vitest';
import { server } from '@/mocks/node';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';

type Json = {
  code?: string;
  details?: Record<string, unknown>;
  id?: string;
  task_id?: string;
  original_text?: string;
  hint?: string;
  items?: { title?: string; content_md?: string; source_type?: string }[];
  duplicates?: { item_index: number; entry_id?: string; title?: string }[];
  quota_remaining?: number;
};

type Res = { status: number; json: Json | Json[] | null };

const api = async (path: string, body?: unknown): Promise<Res> => {
  const res = await fetch(`http://localhost/api/v1${path}`, {
    method: 'POST',
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? (JSON.parse(text) as Json | Json[]) : null };
};

const raw = async (path: string, body: string): Promise<Res> => {
  const res = await fetch(`http://localhost/api/v1${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  });
  const text = await res.text();
  return { status: res.status, json: text ? (JSON.parse(text) as Json) : null };
};

const obj = (res: Res) => res.json as Json;
const rows = (res: Res) =>
  res.json as {
    id?: string;
    title?: string;
    source_type?: string;
    source_ref_id?: string;
    version?: number;
    content_md?: string;
    status?: string;
  }[];

const expectDetails = (
  res: Res,
  status: number,
  code: string,
  details: Record<string, unknown>,
) => {
  expect(res.status).toBe(status);
  expect(obj(res).code).toBe(code);
  expect(obj(res).details).toEqual(details);
};

const FILE_A = '33333333-3333-4333-8333-333333333333';
const FILE_B = '33333333-3333-4333-8333-333333333334';
const FILE_PENDING = '33333333-3333-4333-8333-333333333331';
const FILE_DELETED = '33333333-3333-4333-8333-333333333332';
const FILE_EMPTY = '33333333-3333-4333-8333-333333333335';
const MISSING = '44444444-4444-4444-8444-444444444444';
const CONV = '55555555-5555-4555-8555-555555555555';
const OTHER_CAT = '66666666-6666-4666-8666-666666666666';
const OTHER_SPACE = '77777777-7777-4777-8777-777777777777';

const st = mockKnowledge.state;
const alive = () => st.entries.filter((e) => !e.deleted);
const catId = () => st.categories[0]!.id!;
const spaceId = () => st.spaces[0]!.id!;

beforeEach(() => {
  mockKnowledge.reset();
});

describe('POST /organize 来源', () => {
  it('缺 source、多键、非对象都是 400，且不建任务不扣次', async () => {
    expectDetails(await api('/organize', {}), 400, 'VALIDATION_ERROR', {
      field: 'source',
      reason: 'required',
    });
    expectDetails(await api('/organize', { source: {} }), 400, 'VALIDATION_ERROR', {
      field: 'source',
      reason: 'one_of',
    });
    expectDetails(await api('/organize', { source: [] }), 400, 'VALIDATION_ERROR', {
      field: 'source',
      reason: 'must_be_object',
    });
    const both = await api('/organize', { source: { text: 'a', entry_id: MISSING } });
    expectDetails(both, 400, 'VALIDATION_ERROR', { field: 'source', reason: 'one_of' });
    expect(st.organizeUsed).toBe(0);
    expect(st.tasks.size).toBe(0);
  });

  it('条目不存在 404，坏 id 400，空正文 400；有正文时原文只用 content_md', async () => {
    expect((await api('/organize', { source: { entry_id: MISSING } })).status).toBe(404);
    expectDetails(
      await api('/organize', { source: { entry_id: 'bad' } }),
      400,
      'VALIDATION_ERROR',
      {
        field: 'source.entry_id',
        reason: 'must_be_uuid',
      },
    );
    const entry = st.entries[0]!;
    entry.title = '';
    entry.question = '';
    entry.content_md = '';
    expectDetails(
      await api('/organize', { source: { entry_id: entry.id } }),
      400,
      'VALIDATION_ERROR',
      { field: 'source.entry_id', reason: 'empty' },
    );
    entry.title = '标题不进原文';
    entry.question = '问题不进原文';
    entry.content_md = '只留正文';
    const ok = await api('/organize', { source: { entry_id: entry.id } });
    expect(ok.status).toBe(200);
    expect(obj(ok).original_text).toBe('只留正文');
    expect(obj(ok).items?.[0]?.source_type).toBe('ai');
    expect(st.organizeUsed).toBe(1);
  });

  it('file_ids 形状、未解析、已删、空文本与两文件拼接', async () => {
    expectDetails(await api('/organize', { source: { file_ids: [] } }), 400, 'VALIDATION_ERROR', {
      field: 'source.file_ids',
      reason: 'min_items_1',
    });
    expectDetails(await api('/organize', { source: { file_ids: 'x' } }), 400, 'VALIDATION_ERROR', {
      field: 'source.file_ids',
      reason: 'must_be_array',
    });
    const six = Array.from({ length: 6 }, () => FILE_A);
    expectDetails(await api('/organize', { source: { file_ids: six } }), 400, 'VALIDATION_ERROR', {
      field: 'source.file_ids',
      reason: 'max_items_5',
    });
    expectDetails(
      await api('/organize', { source: { file_ids: ['nope'] } }),
      400,
      'VALIDATION_ERROR',
      { field: 'source.file_ids[0]', reason: 'must_be_uuid' },
    );
    st.uploads.push({
      id: FILE_PENDING,
      parse_status: 'pending',
      extracted_text: '还没好',
      file_deleted_at: null,
    });
    expectDetails(
      await api('/organize', { source: { file_ids: [FILE_PENDING] } }),
      409,
      'STATE_CONFLICT',
      { reason: 'file_not_ready', file_id: FILE_PENDING },
    );
    st.uploads.push({
      id: FILE_DELETED,
      parse_status: 'done',
      extracted_text: '已删',
      file_deleted_at: '2026-10-28T00:00:00Z',
    });
    expect((await api('/organize', { source: { file_ids: [FILE_DELETED] } })).status).toBe(404);
    expect((await api('/organize', { source: { file_ids: [MISSING] } })).status).toBe(404);
    st.uploads.push({
      id: FILE_EMPTY,
      parse_status: 'done',
      extracted_text: '  \n',
      file_deleted_at: null,
    });
    expectDetails(
      await api('/organize', { source: { file_ids: [FILE_EMPTY] } }),
      400,
      'VALIDATION_ERROR',
      { field: 'source.file_ids', reason: 'empty' },
    );
    st.uploads.push(
      { id: FILE_A, parse_status: 'done', extracted_text: '甲段', file_deleted_at: null },
      { id: FILE_B, parse_status: 'done', extracted_text: '乙段', file_deleted_at: null },
    );
    const ok = await api('/organize', { source: { file_ids: [FILE_A, FILE_B, FILE_A] } });
    expect(ok.status).toBe(200);
    expect(obj(ok).original_text).toBe('甲段\n\n乙段');
    expect(obj(ok).items?.[0]?.source_type).toBe('file');
    expect(st.organizeUsed).toBe(1);
  });

  it('allow_split 非布尔在解析来源之前拒绝；false 只留 1 条', async () => {
    expectDetails(
      await api('/organize', { source: { entry_id: MISSING }, allow_split: 'no' }),
      400,
      'VALIDATION_ERROR',
      { field: 'allow_split', reason: 'must_be_boolean' },
    );
    expect(st.organizeUsed).toBe(0);
    const ok = await api('/organize', { source: { text: '甲\n\n乙' }, allow_split: false });
    expect(ok.status).toBe(200);
    expect(obj(ok).items).toHaveLength(1);
    expect(obj(ok).original_text).toBe('甲\n\n乙');
    expect(st.tasks.get(obj(ok).task_id!)?.type).toBe('organize');
  });

  it('正文超 20000 码点是 400；maxInputChars 更小才是 413，都不扣次', async () => {
    expectDetails(
      await api('/organize', { source: { text: 'a'.repeat(20001) } }),
      400,
      'VALIDATION_ERROR',
      { field: 'source.text', reason: 'max_length_20000' },
    );
    expectDetails(await api('/organize', { source: { text: '' } }), 400, 'VALIDATION_ERROR', {
      field: 'source.text',
      reason: 'min_length_1',
    });
    expectDetails(await api('/organize', { source: { text: 1 } }), 400, 'VALIDATION_ERROR', {
      field: 'source.text',
      reason: 'must_be_string',
    });
    st.maxInputChars = 5;
    expectDetails(
      await api('/organize', { source: { text: '123456' } }),
      413,
      'PAYLOAD_TOO_LARGE',
      {
        field: 'source',
        limit: 5,
      },
    );
    expect(st.organizeUsed).toBe(0);
    expect(st.tasks.size).toBe(0);
  });

  it('合法粘贴仍按空行拆分，疑似重复用包含匹配，并扣 1 次', async () => {
    const ok = await api('/organize', { source: { text: '星型模型\n要点\n\n全新的段落' } });
    expect(ok.status).toBe(200);
    expect(obj(ok).items).toHaveLength(2);
    expect(obj(ok).duplicates).toEqual([
      { item_index: 0, entry_id: st.entries[0]!.id, title: '星型模型和雪花模型的区别' },
    ]);
    expect(st.organizeUsed).toBe(1);
    expect(alive()).toHaveLength(1);
  });

  it('标题仍按 UTF-16 截到 30，不用码点', async () => {
    const line = '😀'.repeat(20);
    const ok = await api('/organize', { source: { text: line } });
    expect(obj(ok).items?.[0]?.title).toBe(line.slice(0, 30));
    expect(obj(ok).items?.[0]?.title?.length).toBe(30);
  });

  it('额度已满是 429 且只有 key；超时在额度之后，413 在额度之前', async () => {
    st.organizeUsed = 30;
    const full = await api('/organize', { source: { text: '一段 [mock:timeout]' } });
    expectDetails(full, 429, 'QUOTA_EXCEEDED', { key: 'organize_daily' });
    expect(st.organizeUsed).toBe(30);
    st.organizeUsed = 23;
    const timeout = await api('/organize', { source: { text: '段落 [mock:timeout]' } });
    expect(timeout.status).toBe(504);
    expect(obj(timeout).code).toBe('AI_TIMEOUT');
    expect(st.organizeUsed).toBe(23);
    st.maxInputChars = 5;
    const tooBig = await api('/organize', { source: { text: '123456 [mock:timeout]' } });
    expect(tooBig.status).toBe(413);
    expect(st.organizeUsed).toBe(23);
  });
});
