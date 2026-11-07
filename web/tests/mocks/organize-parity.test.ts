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

describe('POST /organize/:taskId/confirm', () => {
  const confirm = (taskId: string, body: unknown) => api(`/organize/${taskId}/confirm`, body);

  it('空正文和坏 JSON 先于任务；坏 id 400，未知 uuid 404', async () => {
    expectDetails(await raw(`/organize/${MISSING}/confirm`, '   '), 400, 'VALIDATION_ERROR', {
      field: 'body',
      reason: 'required',
    });
    expectDetails(await raw(`/organize/${MISSING}/confirm`, '{'), 400, 'VALIDATION_ERROR', {
      field: 'body',
      reason: 'invalid_json',
    });
    expectDetails(await confirm('nope', { items: [] }), 400, 'VALIDATION_ERROR', {
      field: 'taskId',
      reason: 'must_be_uuid',
    });
    expect((await confirm(MISSING, { items: [{}] })).status).toBe(404);
    expect(obj(await confirm(MISSING, { items: [{}] })).code).toBe('NOT_FOUND');
  });

  it('未完成 409，已确认 409 且不重复入库；items 形状在这两步之后', async () => {
    const created = await api('/organize', { source: { text: '待确认' } });
    const taskId = obj(created).task_id!;
    st.tasks.get(taskId)!.status = 'running';
    expectDetails(await confirm(taskId, { items: [{ title: '待确认' }] }), 409, 'STATE_CONFLICT', {
      reason: 'task_not_ready',
    });
    expect(st.tasks.get(taskId)!.confirmed).toBe(false);
    st.tasks.get(taskId)!.status = 'succeeded';
    const saved = await confirm(taskId, {
      items: [{ title: '待确认', category_id: catId(), content_md: '新正文' }],
    });
    expect(saved.status).toBe(201);
    expect(rows(saved)).toHaveLength(1);
    expect(rows(saved)[0]).toMatchObject({
      title: '待确认',
      source_type: 'ai',
      source_ref_id: taskId,
      status: 'active',
    });
    expect(alive()).toHaveLength(2);
    const again = await confirm(taskId, { items: [] });
    expectDetails(again, 409, 'STATE_CONFLICT', { reason: 'already_confirmed' });
    expect(alive()).toHaveLength(2);
    expect(st.tasks.has(taskId)).toBe(true);
  });

  it('items 必须是 1 到 20 条，缺标题或缺分类是 400', async () => {
    const created = await api('/organize', { source: { text: '待确认' } });
    const taskId = obj(created).task_id!;
    expectDetails(await confirm(taskId, { items: {} }), 400, 'VALIDATION_ERROR', {
      field: 'items',
      reason: 'must_be_array',
    });
    expectDetails(await confirm(taskId, { items: [] }), 400, 'VALIDATION_ERROR', {
      field: 'items',
      reason: 'min_items_1',
    });
    expectDetails(
      await confirm(taskId, { items: Array.from({ length: 21 }, () => ({ title: 'x' })) }),
      400,
      'VALIDATION_ERROR',
      { field: 'items', reason: 'max_items_20' },
    );
    expectDetails(
      await confirm(taskId, { items: [{ category_id: catId() }] }),
      400,
      'VALIDATION_ERROR',
      {
        field: 'items[0].title',
        reason: 'required',
      },
    );
    expectDetails(await confirm(taskId, { items: [{ title: '甲' }] }), 400, 'VALIDATION_ERROR', {
      field: 'items[0].category_id',
      reason: 'required',
    });
    expect(st.tasks.get(taskId)!.confirmed).toBe(false);
    expect(alive()).toHaveLength(1);
  });

  it('分类不存在或不在空间里是 400；条目上限 409 且保持未确认', async () => {
    const created = await api('/organize', { source: { text: '待确认' } });
    const taskId = obj(created).task_id!;
    expectDetails(
      await confirm(taskId, { items: [{ title: '甲', category_id: MISSING }] }),
      400,
      'VALIDATION_ERROR',
      { field: 'category_id', reason: 'not_found' },
    );
    st.categories.push({
      id: OTHER_CAT,
      space_id: OTHER_SPACE,
      parent_id: null,
      name: '别处',
      sort: 9,
      entry_count: 0,
    });
    expectDetails(
      await confirm(taskId, {
        items: [{ title: '甲', category_id: OTHER_CAT, space_id: spaceId() }],
      }),
      400,
      'VALIDATION_ERROR',
      { field: 'category_id', reason: 'not_in_space' },
    );
    st.entriesMax = alive().length;
    expectDetails(
      await confirm(taskId, { items: [{ title: '甲', category_id: catId() }] }),
      409,
      'LIMIT_EXCEEDED',
      { resource: 'entry', limit: alive().length },
    );
    expect(st.tasks.get(taskId)!.confirmed).toBe(false);
    expect(alive()).toHaveLength(1);
  });

  it('replace_entry_id 原地更新；目标不存在 404', async () => {
    const existing = st.entries[0]!;
    const before = existing.id;
    const created = await api('/organize', { source: { text: '新标题' } });
    const saved = await confirm(obj(created).task_id!, {
      replace_entry_id: before,
      items: [{ title: '新标题', content_md: '改过' }],
    });
    expect(saved.status).toBe(201);
    expect(rows(saved)).toHaveLength(1);
    expect(rows(saved)[0]).toMatchObject({ id: before, title: '新标题', content_md: '改过' });
    expect(rows(saved)[0]?.version).toBe(2);
    expect(alive()).toHaveLength(1);
    const other = await api('/organize', { source: { text: '另一条' } });
    const missing = await confirm(obj(other).task_id!, {
      replace_entry_id: MISSING,
      items: [{ title: '另一条' }],
    });
    expect(missing.status).toBe(404);
    expect(alive()).toHaveLength(1);
    expect(st.tasks.get(obj(other).task_id!)!.confirmed).toBe(false);
  });
});

describe('知识库处理器上的会话来源', () => {
  beforeEach(() => {
    server.use(...knowledgeHandlers);
  });

  it('空会话 400，不存在 404；读书会话给出笔记条数，确认 source_type=reading', async () => {
    st.conversations.push({ id: CONV, type: 'chat', book_title: null, messages: [] });
    expectDetails(
      await api('/organize', { source: { conversation_id: CONV } }),
      400,
      'VALIDATION_ERROR',
      { field: 'source.conversation_id', reason: 'empty' },
    );
    expect((await api('/organize', { source: { conversation_id: MISSING } })).status).toBe(404);
    expect(st.organizeUsed).toBe(0);
    st.conversations[0] = {
      id: CONV,
      type: 'reading',
      book_title: '星型',
      messages: ['今天的摘录'],
    };
    const res = await api('/organize', { source: { conversation_id: CONV } });
    expect(res.status).toBe(200);
    expect(obj(res).hint).toBe('这本书已经有 1 条笔记');
    expect(obj(res).items?.[0]?.source_type).toBe('reading');
    expect(st.tasks.get(obj(res).task_id!)?.type).toBe('reading_to_entry');
    const saved = await api(`/organize/${obj(res).task_id}/confirm`, {
      items: [{ title: '今天的摘录', category_id: catId() }],
    });
    expect(saved.status).toBe(201);
    expect(rows(saved)[0]?.source_type).toBe('reading');
  });
});

describe('知识库处理器上的简历与 JD', () => {
  beforeEach(() => {
    server.use(...knowledgeHandlers);
  });

  it('purpose=resume 上传后整理拿不到原文，与服务端一样 404 且不扣次', async () => {
    const secret = '简历原文-不该进整理';
    const fd = new FormData();
    fd.set('purpose', 'resume');
    fd.set('file', new File([secret], 'cv.md', { type: 'text/markdown' }));
    const up = await fetch('http://localhost/api/v1/files', { method: 'POST', body: fd });
    expect(up.status).toBe(201);
    const file = (await up.json()) as { id?: string };
    expect(file.id).toEqual(expect.any(String));
    expect(st.uploads.some((row) => row.id === file.id)).toBe(false);
    const org = await api('/organize', { source: { file_ids: [file.id] } });
    expect(org.status).toBe(404);
    expect(obj(org).code).toBe('NOT_FOUND');
    expect(obj(org).original_text).toBeUndefined();
    expect(JSON.stringify(org.json)).not.toContain(secret);
    expect(st.organizeUsed).toBe(0);
    expect(st.tasks.size).toBe(0);
  });

  it('purpose=jd 上传后整理读到正文，与服务端一样 200', async () => {
    const text = '岗位要求熟悉 Hive 与 Spark';
    const fd = new FormData();
    fd.set('purpose', 'jd');
    fd.set('file', new File([text], 'jd.md', { type: 'text/markdown' }));
    const up = await fetch('http://localhost/api/v1/files', { method: 'POST', body: fd });
    expect(up.status).toBe(201);
    const file = (await up.json()) as { id?: string };
    const org = await api('/organize', { source: { file_ids: [file.id] } });
    expect(org.status).toBe(200);
    expect(obj(org).original_text).toContain(text);
    expect(st.organizeUsed).toBe(1);
  });
});

describe('默认栈上的上传与读书整理', () => {
  it('POST /files 写入解析文本，随后 file_ids 整理为 200', async () => {
    const fd = new FormData();
    fd.set('file', new File(['甲段正文'], 'note.md', { type: 'text/markdown' }));
    const up = await fetch('http://localhost/api/v1/files', { method: 'POST', body: fd });
    expect(up.status).toBe(201);
    const file = (await up.json()) as { id?: string };
    const org = await api('/organize', { source: { file_ids: [file.id] } });
    expect(org.status).toBe(200);
    expect(obj(org).original_text).toContain('甲段正文');
  });

  it('读书会话带第二个 source 键返回 400 one_of', async () => {
    const created = await api('/conversations', { type: 'reading', book_title: '虚构书' });
    expect(created.status).toBe(201);
    const org = await api('/organize', {
      source: { conversation_id: obj(created).id, text: '另一来源' },
    });
    expectDetails(org, 400, 'VALIDATION_ERROR', { field: 'source', reason: 'one_of' });
  });

  it('读书整理再次确认是 409 already_confirmed', async () => {
    const created = await api('/conversations', { type: 'reading', book_title: '虚构书' });
    expect(created.status).toBe(201);
    const org = await api('/organize', { source: { conversation_id: obj(created).id } });
    expect(org.status).toBe(200);
    const taskId = obj(org).task_id!;
    const first = await api(`/organize/${taskId}/confirm`, { items: [{ title: '观点' }] });
    expect(first.status).toBe(201);
    const again = await api(`/organize/${taskId}/confirm`, { items: [{ title: '观点' }] });
    expectDetails(again, 409, 'STATE_CONFLICT', { reason: 'already_confirmed' });
  });
});
