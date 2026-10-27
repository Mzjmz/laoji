/**
 * GET /ppt/templates 与 POST /ppt/projects/{id}/generate 的 202 对齐 openapi。
 * Q6-13：响应里始终返回的键写入 schema required。多出来的键、改名、缺 required 都失败。
 * outline 在还没有大纲时会被省略，style 未设置时不返回，所以这两键不进 required。
 * 字段名以 api/openapi.yaml 为准（仓库里没有 docs/api/openapi.yaml）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PATCH } from '@/app/api/v1/ppt/projects/[projectId]/route';
import { POST as generate } from '@/app/api/v1/ppt/projects/[projectId]/generate/route';
import { POST as create } from '@/app/api/v1/ppt/projects/route';
import { GET as templates } from '@/app/api/v1/ppt/templates/route';
import { setPptDb, PptDb } from '@/server/ppt/projects';

const bag = vi.hoisted(() => ({ pending: [] as Array<() => Promise<void>> }));
vi.mock('next/server', () => ({
  after: (task: () => Promise<void> | void) => {
    bag.pending.push(async () => {
      await task();
    });
  },
}));
import { UID } from '../kb/helpers';
import { call, installMemDeps } from '../kb/route-helpers';

const st = installMemDeps();
beforeEach(() => {
  bag.pending.length = 0;
  setPptDb(new PptDb());
});
afterEach(() => setPptDb(null));

type Schema = {
  $ref?: string;
  type?: string | string[];
  enum?: unknown[];
  properties?: Record<string, Schema>;
  items?: Schema;
  required?: string[];
  additionalProperties?: boolean | Schema;
  format?: string;
  minItems?: number;
  maxItems?: number;
};
type Spec = {
  paths: Record<
    string,
    Record<
      string,
      { responses?: Record<string, { content?: Record<string, { schema?: Schema }> }> }
    >
  >;
  components: { schemas: Record<string, Schema> };
};

const spec = parse(
  fs.readFileSync(path.resolve(__dirname, '../../../../api/openapi.yaml'), 'utf8'),
) as Spec;
const schemas = spec.components.schemas;

const TEMPLATE_REQUIRED = ['id', 'name', 'thumbnail_url'];
const SCOPE_REQUIRED = ['book_title', 'audience', 'pages', 'focus_chapters'];
const PROJECT_REQUIRED = [
  'id',
  'conversation_id',
  'step',
  'scope',
  'template_id',
  'status',
  'stale_flags',
  'file_expires_at',
  'download_url_expires_at',
  'error',
];

function deref(ref: string): Schema {
  let cur: unknown = spec;
  for (const part of ref.replace(/^#\//, '').split('/')) {
    if (!cur || typeof cur !== 'object') throw new Error(`bad ref ${ref}`);
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur as Schema;
}
function resolve(schema: Schema, depth = 0): Schema {
  if (depth > 12) throw new Error('schema too deep');
  return schema.$ref ? resolve(deref(schema.$ref), depth + 1) : schema;
}
function responseSchema(pathname: string, method: string, status: string): Schema {
  const schema =
    spec.paths[pathname]?.[method]?.responses?.[status]?.content?.['application/json']?.schema;
  if (!schema) throw new Error(`no schema ${method} ${pathname} ${status}`);
  return schema;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function typeOk(value: unknown, kind: string): boolean {
  if (kind === 'null') return value === null;
  if (value === null) return false;
  if (kind === 'string') return typeof value === 'string';
  if (kind === 'boolean') return typeof value === 'boolean';
  if (kind === 'integer') return typeof value === 'number' && Number.isInteger(value);
  if (kind === 'number') return typeof value === 'number' && !Number.isNaN(value);
  if (kind === 'array') return Array.isArray(value);
  if (kind === 'object') return typeof value === 'object' && !Array.isArray(value);
  return false;
}
function seen(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}
function problems(value: unknown, raw: Schema, at = '$'): string[] {
  const schema = resolve(raw);
  const types = schema.type ? (Array.isArray(schema.type) ? schema.type : [schema.type]) : null;
  if (types && !types.some((kind) => typeOk(value, kind)))
    return [`${at}: type ${types.join('|')} got ${seen(value)}`];
  if (schema.enum && !schema.enum.some((item) => item === value))
    return [`${at}: enum got ${JSON.stringify(value)}`];
  if (value === null || value === undefined) return [];
  if (typeof value === 'string' && schema.format === 'uuid' && !UUID.test(value))
    return [`${at}: format uuid`];
  if (typeof value === 'string' && schema.format === 'date-time' && !DATE_TIME.test(value))
    return [`${at}: format date-time`];
  if (Array.isArray(value)) {
    const out: string[] = [];
    if (schema.minItems !== undefined && value.length < schema.minItems)
      out.push(`${at}: minItems ${schema.minItems}`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems)
      out.push(`${at}: maxItems ${schema.maxItems}`);
    if (schema.items) {
      value.forEach((item, i) => out.push(...problems(item, schema.items!, `${at}[${i}]`)));
    }
    return out;
  }
  if (typeof value !== 'object') return [];
  const properties = schema.properties ?? {};
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  const declared = Object.keys(properties);
  const out: string[] = [];
  const extra = schema.additionalProperties;
  for (const key of keys) {
    if (declared.includes(key)) continue;
    if (extra === true) continue;
    if (extra && typeof extra === 'object')
      out.push(...problems(record[key], extra, `${at}.${key}`));
    else out.push(`${at}: extra field ${key}`);
  }
  for (const key of schema.required ?? []) {
    if (!keys.includes(key)) out.push(`${at}: missing field ${key}`);
  }
  for (const key of keys) {
    if (properties[key]) out.push(...problems(record[key], properties[key], `${at}.${key}`));
  }
  return out;
}

const page = (title: string) => ({ title, points: ['甲要点', '乙要点'] });

describe('PPT openapi 合同', () => {
  it('AC-12-11: GET /ppt/templates 字段名与 required 对齐 PptTemplate', async () => {
    expect(schemas.PptTemplate?.required).toEqual(TEMPLATE_REQUIRED);
    const listed = responseSchema('/ppt/templates', 'get', '200');
    expect(listed.type).toBe('array');
    expect(listed.items?.$ref).toBe('#/components/schemas/PptTemplate');

    const res = await call(templates, 'GET');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    const body = res.body as unknown as Record<string, unknown>[];
    expect(problems(body, listed)).toEqual([]);
    expect(body.map((item) => item.id)).toEqual(['candy_purple', 'ink_wash', 'clear_blue']);
    for (const item of body) {
      expect(Object.keys(item).sort()).toEqual([...TEMPLATE_REQUIRED].sort());
    }
  });

  it('AC-12-5/8/9: POST generate 202 的 status、stale_flags、file_expires_at、download_url_expires_at 名称与 required 对齐 PptProject', async () => {
    expect(schemas.PptScope?.required).toEqual(SCOPE_REQUIRED);
    expect(schemas.PptProject?.required).toEqual(PROJECT_REQUIRED);
    for (const name of [
      'status',
      'stale_flags',
      'file_expires_at',
      'download_url_expires_at',
    ] as const) {
      expect(PROJECT_REQUIRED).toContain(name);
      expect(schemas.PptProject?.properties?.[name]).toBeTruthy();
    }
    const accepted = responseSchema('/ppt/projects/{projectId}/generate', 'post', '202');
    expect(accepted.$ref).toBe('#/components/schemas/PptProject');

    const conv = await st.repo.insertConversation({
      user_id: UID,
      type: 'reading',
      title: null,
      use_kb: false,
      space_scope: { mode: 'all' },
      book_title: '虚构书稿',
      book_author: null,
    });
    const created = await call(create, 'POST', { body: { conversation_id: conv.id } });
    expect(created.status).toBe(201);
    const id = String(created.body?.id);
    const saved = await call(PATCH, 'PATCH', {
      params: { projectId: id },
      body: {
        outline: [page('开场'), page('方法'), page('收束')],
        template_id: 'candy_purple',
      },
    });
    expect(saved.status).toBe(200);

    const res = await call(generate, 'POST', { params: { projectId: id } });
    expect(res.status).toBe(202);
    expect(problems(res.body, accepted)).toEqual([]);
    const body = res.body as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual([...PROJECT_REQUIRED, 'outline'].sort());
    // 受理当刻文件还没写完：键必须在，值是 null，不能改名或省掉。
    expect(body.status).toBe('generating');
    expect(body.stale_flags).toEqual({});
    expect(body.file_expires_at).toBeNull();
    expect(body.download_url_expires_at).toBeNull();
    expect(body.template_id).toBe('candy_purple');
    expect(bag.pending).toHaveLength(1);
  });
});
