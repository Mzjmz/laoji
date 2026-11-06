/** Q11-20 prep contract（Q6-13）。server.use(handlers) 打 handlers.ts。字段缺一或多余即失败；不一致则 it.fails，不改产品代码。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { beforeEach, describe, expect, it } from 'vitest';
import type { components } from '@/api/generated/schema';
import { handlers, resetMockState } from '@/mocks/handlers';
import { mockPrep } from '@/mocks/prep/control';
import { prepHandlers } from '@/mocks/prep/handlers';
import { server } from '@/mocks/node';
import { ERROR_STATUS } from '@/server/http/respond';

type Schema = {
  $ref?: string; type?: string | string[]; enum?: unknown[];
  properties?: Record<string, Schema>; items?: Schema; required?: string[];
  additionalProperties?: boolean | Schema; allOf?: Schema[]; format?: string;
  content?: Record<string, { schema?: Schema }>;
  responses?: Record<string, Schema>;
};
type Spec = {
  info: { 'x-error-codes': Record<string, string> };
  paths: Record<string, Record<string, { responses?: Record<string, Schema> }>>;
  components: { schemas: Record<string, Schema> };
};

const spec = parse(
  fs.readFileSync(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../api/openapi.yaml'),
    'utf8',
  ),
) as Spec;
const schemas = spec.components.schemas;

function deref(ref: string): Schema {
  let cur: unknown = spec;
  for (const part of ref.replace(/^#\//, '').split('/')) {
    if (!cur || typeof cur !== 'object') throw new Error(`bad ref ${ref}`);
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur as Schema;
}
function flatten(schema: Schema, depth = 0): Schema {
  if (depth > 16) throw new Error('schema too deep');
  const node = schema.$ref ? flatten(deref(schema.$ref), depth + 1) : schema;
  if (!node.allOf) return node;
  const properties: Record<string, Schema> = {};
  const required: string[] = [];
  for (const part of node.allOf) {
    const flat = flatten(part, depth + 1);
    Object.assign(properties, flat.properties);
    required.push(...(flat.required ?? []));
  }
  return { type: 'object', properties, required };
}
function responseSchema(pathname: string, method: string, status: number): Schema {
  let node: Schema | undefined = spec.paths[pathname]?.[method]?.responses?.[String(status)];
  if (!node) throw new Error(`no response ${method} ${pathname} ${status}`);
  if (node.$ref) node = deref(node.$ref);
  const schema = node.content?.['application/json']?.schema;
  if (!schema) throw new Error(`no schema ${method} ${pathname} ${status}`);
  return schema;
}
function statusOf(code: string): number {
  const text = spec.info['x-error-codes'][code];
  const match = /^(\d+)/.exec(text ?? '');
  if (!match) throw new Error(`no x-error-codes status for ${code}`);
  return Number(match[1]);
}
const ANALYZE = ['none', 'generating', 'partial', 'ready', 'failed'] as const;
const STEP = ['pending', 'running', 'ok', 'failed'] as const;
const STEP_LATER = [...STEP, 'skipped'] as const;
const ERRORS = { TASK_IN_PROGRESS: 409, RETRY_EXPIRED: 409, RETRY_LIMIT: 429, RESUME_UPLOAD_DISABLED: 403 } as const;
type Eq<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type _PinA = Eq<(typeof ANALYZE)[number], components['schemas']['AnalyzeStatus']>;
type _PinB = Eq<(typeof STEP)[number], components['schemas']['StepStatus']['breakdown']>;
type _PinM = Eq<(typeof STEP_LATER)[number], components['schemas']['StepStatus']['match']>;
type _PinP = Eq<(typeof STEP_LATER)[number], components['schemas']['StepStatus']['plan']>;
type _PinE = Eq<keyof typeof ERRORS, Extract<components['schemas']['Error']['code'], keyof typeof ERRORS>>;
const _pins: [_PinA, _PinB, _PinM, _PinP, _PinE] = [true, true, true, true, true];
void _pins;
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
/** Q6-13：requireAll 时 schema 里列出的字段缺一即失败。嵌套对象始终封闭。 */
function validate(value: unknown, raw: Schema, at = '$', requireAll = true): string[] {
  const schema = flatten(raw);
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
  if (Array.isArray(value))
    return schema.items
      ? value.flatMap((item, i) => validate(item, schema.items!, `${at}[${i}]`))
      : [];
  if (typeof value !== 'object') return [];
  const properties = schema.properties;
  if (!properties) return [];
  const problems: string[] = [];
  const keys = Object.keys(value);
  const declared = Object.keys(properties);
  if (schema.additionalProperties !== true)
    for (const key of keys) if (!declared.includes(key)) problems.push(`${at}: extra field ${key}`);
  if (requireAll)
    for (const key of declared) if (!keys.includes(key)) problems.push(`${at}: missing field ${key}`);
  for (const key of keys)
    if (properties[key])
      problems.push(
        ...validate((value as Record<string, unknown>)[key], properties[key], `${at}.${key}`),
      );
  return problems;
}

const analyzeSchema = schemas.AnalyzeStatus!;
const stepSchema = schemas.StepStatus!;
const jobCard = responseSchema('/job-cards', 'post', 201);
const uploadFile = responseSchema('/files', 'post', 201);
const errorSchema = responseSchema('/job-cards/{jobCardId}/breakdown', 'post', 409);
const BASE = 'http://localhost/api/v1';

beforeEach(() => {
  resetMockState();
  server.use(...handlers);
});

async function call(method: string, pathname: string, scenario?: string) {
  const res = await fetch(BASE + pathname, {
    method,
    headers: scenario ? { 'x-mock-scenario': scenario } : {},
    body: method === 'GET' ? undefined : '{}',
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Record<string, unknown> };
}
async function create() {
  const res = await call('POST', '/job-cards');
  expect(res.status).toBe(201);
  expect(res.body.title).toBe('大数据开发工程师');
  return res.body;
}
async function untilSettled(id: string) {
  let card: Record<string, unknown> | undefined;
  for (let i = 0; i < 12; i++) {
    const res = await call('GET', `/job-cards/${id}`);
    expect(res.status).toBe(200);
    card = res.body;
    if (card.analyze_status !== 'generating' && card.phase !== 'running') return card;
  }
  throw new Error(`still generating: ${JSON.stringify(card?.step_status)}`);
}
function expectStatusEnums(card: Record<string, unknown>) {
  expect(validate(card.analyze_status, analyzeSchema)).toEqual([]);
  expect(validate(card.step_status, stepSchema)).toEqual([]);
  expect(validate(card, jobCard, '$', false)).toEqual([]);
}

describe('Q11-20 prep mock contract', () => {
  it('AC-09-40: AnalyzeStatus、StepStatus 与四个错误码以 openapi 为准，不放宽', () => {
    expect(flatten(analyzeSchema).enum).toEqual([...ANALYZE]);
    const steps = flatten(stepSchema).properties!;
    expect(flatten(steps.breakdown!).enum).toEqual([...STEP]);
    expect(flatten(steps.match!).enum).toEqual([...STEP_LATER]);
    expect(flatten(steps.plan!).enum).toEqual([...STEP_LATER]);
    expect(flatten(steps.breakdown!).enum).not.toContain('skipped');
    expect(ANALYZE).toContain('partial');
    expect(ANALYZE).not.toContain('ok');
    expect(STEP_LATER).toEqual(expect.arrayContaining(['ok', 'failed', 'skipped']));
    const codes = flatten(schemas.Error!).properties!.code!.enum;
    for (const [code, status] of Object.entries(ERRORS)) {
      expect(codes).toContain(code);
      expect(statusOf(code)).toBe(status);
    }
  });

  it('AC-09-40: 封闭校验拒绝 analyze_status=ok、breakdown=skipped 和多余字段', () => {
    expect(validate('ok', analyzeSchema)).toEqual(['$: enum got "ok"']);
    expect(validate('partial', analyzeSchema)).toEqual([]);
    expect(validate('failed', analyzeSchema)).toEqual([]);
    expect(
      validate({ breakdown: 'skipped', match: 'failed', plan: 'skipped' }, stepSchema),
    ).toEqual(['$.breakdown: enum got "skipped"']);
    expect(validate({ breakdown: 'ok', match: 'ok', plan: 'ok', extra: 1 }, stepSchema)).toEqual([
      '$: extra field extra',
    ]);
    expect(validate({ breakdown: 'ok', match: 'ok' }, stepSchema)).toEqual([
      '$: missing field plan',
    ]);
  });

  it('AC-09-40: POST /job-cards 201 的 analyze_status=none，step_status 三步 pending', async () => {
    const card = await create();
    expect(card.analyze_status).toBe('none');
    expect(card.step_status).toEqual({ breakdown: 'pending', match: 'pending', plan: 'pending' });
    expect(card.phase).toBe('done');
    expectStatusEnums(card);
  });

  it('AC-09-40: GET 轮询成功 analyze_status=ready，step_status 为 ok/ok/ok', async () => {
    const card = await create();
    const accepted = await call('POST', `/job-cards/${card.id}/breakdown`);
    expect(accepted.status).toBe(202);
    const done = await untilSettled(String(card.id));
    expect(done.analyze_status).toBe('ready');
    expect(done.phase).toBe('done');
    expect(done.step_status).toEqual({ breakdown: 'ok', match: 'ok', plan: 'ok' });
    expectStatusEnums(done);
  });

  it('AC-09-40: step2_fail 为 partial+failed+skipped，step1_fail 为 failed+skipped，step3_fail 的 plan=failed', async () => {
    const step2 = await create();
    expect((await call('POST', `/job-cards/${step2.id}/breakdown`, 'step2_fail')).status).toBe(202);
    const partial = await untilSettled(String(step2.id));
    expect(partial.analyze_status).toBe('partial');
    expect(partial.phase).toBe('awaiting_retry');
    expect(partial.step_status).toEqual({ breakdown: 'ok', match: 'failed', plan: 'skipped' });
    expectStatusEnums(partial);

    const step1 = await create();
    await call('POST', `/job-cards/${step1.id}/breakdown`, 'step1_fail');
    const failed = await untilSettled(String(step1.id));
    expect(failed.analyze_status).toBe('failed');
    expect(failed.phase).toBe('failed');
    expect(failed.step_status).toEqual({ breakdown: 'failed', match: 'skipped', plan: 'skipped' });
    expectStatusEnums(failed);

    const step3 = await create();
    await call('POST', `/job-cards/${step3.id}/breakdown`, 'step3_fail');
    const planFailed = await untilSettled(String(step3.id));
    expect(planFailed.analyze_status).toBe('partial');
    expect(planFailed.step_status).toEqual({ breakdown: 'ok', match: 'ok', plan: 'failed' });
    expectStatusEnums(planFailed);
  });

  it('AC-09-40: POST breakdown（analyze）202 的 analyze_status=generating，phase=running', async () => {
    const card = await create();
    const accepted = await call('POST', `/job-cards/${card.id}/breakdown`);
    expect(accepted.status).toBe(202);
    expect(accepted.body.analyze_status).toBe('generating');
    expect(accepted.body.phase).toBe('running');
    expect(accepted.body.step_status).toEqual({ breakdown: 'pending', match: 'pending', plan: 'pending' });
    expect(
      validate(accepted.body, responseSchema('/job-cards/{jobCardId}/breakdown', 'post', 202), '$', false),
    ).toEqual([]);
    expectStatusEnums(accepted.body);
  });

  it('AC-09-40: POST retry 202 的 analyze_status=generating，phase=running', async () => {
    const card = await create();
    await call('POST', `/job-cards/${card.id}/breakdown`, 'step2_fail');
    const partial = await untilSettled(String(card.id));
    expect(partial.phase).toBe('awaiting_retry');
    const retried = await call('POST', `/job-cards/${card.id}/retry`);
    expect(retried.status).toBe(202);
    expect(retried.body.analyze_status).toBe('generating');
    expect(retried.body.phase).toBe('running');
    expect(validate(retried.body.step_status, stepSchema)).toEqual([]);
    expect(
      validate(retried.body, responseSchema('/job-cards/{jobCardId}/retry', 'post', 202), '$', false),
    ).toEqual([]);
  });

  it('AC-09-51: POST breakdown TASK_IN_PROGRESS 为 409，错误体匹配 openapi Error', async () => {
    const res = await call('POST', '/job-cards/00000000-0000-4000-8000-0000000000c1/breakdown', 'task_in_progress');
    expect(res.status).toBe(ERRORS.TASK_IN_PROGRESS);
    expect(res.body.code).toBe('TASK_IN_PROGRESS');
    expect(res.body.details).toEqual({ phase: 'running' });
    expect(validate(res.body, errorSchema)).toEqual([]);
  });

  it('AC-09-52: POST retry RETRY_EXPIRED 为 409，code 在 Error 枚举', async () => {
    const res = await call('POST', '/job-cards/00000000-0000-4000-8000-0000000000c1/retry', 'retry_expired');
    expect(res.status).toBe(ERRORS.RETRY_EXPIRED);
    expect(res.body.code).toBe('RETRY_EXPIRED');
    expect(flatten(schemas.Error!).properties!.code!.enum).toContain('RETRY_EXPIRED');
  });

  it('AC-09-52: POST retry RETRY_LIMIT 的 card 与 user 都是 429，details.scope 匹配', async () => {
    for (const scope of ['card', 'user'] as const) {
      const res = await call(
        'POST',
        '/job-cards/00000000-0000-4000-8000-0000000000c1/retry',
        `retry_limit_${scope}`,
      );
      expect(res.status).toBe(ERRORS.RETRY_LIMIT);
      expect(res.body.code).toBe('RETRY_LIMIT');
      expect(res.body.details).toEqual({ scope });
      expect(validate(res.body, responseSchema('/job-cards/{jobCardId}/retry', 'post', 429))).toEqual([]);
    }
  });

  it('AC-09-48: POST /files RESUME_UPLOAD_DISABLED 为 403，code 在 Error 枚举', async () => {
    const res = await call('POST', '/files', 'resume_upload_disabled');
    expect(res.status).toBe(ERRORS.RESUME_UPLOAD_DISABLED);
    expect(res.body.code).toBe('RESUME_UPLOAD_DISABLED');
    expect(flatten(schemas.Error!).properties!.code!.enum).toContain('RESUME_UPLOAD_DISABLED');
    expect(responseSchema('/files', 'post', 403)).toBeTruthy();
  });

  it('AC-09-48: POST /files 201 的 redact_status 为 ok 或 failed，取值落在 UploadFile 枚举', async () => {
    const ok = await call('POST', '/files');
    expect(ok.status).toBe(201);
    expect(ok.body.parse_status).toBe('done');
    expect(ok.body.redact_status).toBe('ok');
    expect(validate(ok.body, uploadFile, '$', false)).toEqual([]);

    const failed = await call('POST', '/files', 'redact_failed');
    expect(failed.status).toBe(201);
    expect(failed.body.redact_status).toBe('failed');
    expect(failed.body.redact_fail_reason).toBe('strong_rule_hit');
    expect(validate(failed.body, uploadFile, '$', false)).toEqual([]);
  });

  it('AC-09-40: job-cards / analyze / retry 的 JobCard 封闭匹配 schema', async () => {
    const created = await create();
    const accepted = await call('POST', `/job-cards/${created.id}/breakdown`);
    const ready = await untilSettled(String(created.id));
    const again = await create();
    await call('POST', `/job-cards/${again.id}/breakdown`, 'step2_fail');
    await untilSettled(String(again.id));
    const retried = await call('POST', `/job-cards/${again.id}/retry`);
    expect(validate(created, jobCard)).toEqual([]);
    expect(validate(accepted.body, responseSchema('/job-cards/{jobCardId}/breakdown', 'post', 202))).toEqual([]);
    expect(validate(ready, responseSchema('/job-cards/{jobCardId}', 'get', 200))).toEqual([]);
    expect(validate(retried.body, responseSchema('/job-cards/{jobCardId}/retry', 'post', 202))).toEqual([]);
  });

  it('AC-09-32: breakdown 脱敏失败仍 202，且 redact_status=failed 时带 redact_fail_reason', async () => {
    const card = await create();
    const res = await call('POST', `/job-cards/${card.id}/breakdown`, 'redact_failed');
    expect(res.status).toBe(202);
    expect(res.body.redact_status).toBe('failed');
    expect(res.body.redact_fail_reason).toBe('strong_rule_hit');
  });

  it('AC-09-48: POST /files 201 封闭匹配 UploadFile', async () => {
    const ok = await call('POST', '/files');
    const failed = await call('POST', '/files', 'redact_failed');
    expect(validate(ok.body, uploadFile)).toEqual([]);
    expect(validate(failed.body, uploadFile)).toEqual([]);
  });

  it('AC-09-52: RETRY_EXPIRED 与 AC-09-48 RESUME_UPLOAD_DISABLED 的错误体封闭匹配 Error', async () => {
    const expired = await call('POST', '/job-cards/00000000-0000-4000-8000-0000000000c1/retry', 'retry_expired');
    const disabled = await call('POST', '/files', 'resume_upload_disabled');
    expect(validate(expired.body, responseSchema('/job-cards/{jobCardId}/retry', 'post', 409))).toEqual([]);
    expect(validate(disabled.body, responseSchema('/files', 'post', 403))).toEqual([]);
  });

  it('AC-09-48: 简历上传关闭时 POST /job-cards 仍返回 201，不返回 RESUME_UPLOAD_DISABLED', async () => {
    expect(spec.paths['/job-cards']?.post?.responses?.['403']).toBeUndefined();
    const res = await call('POST', '/job-cards', 'resume_upload_disabled');
    expect(res.status).toBe(201);
    expect(validate(res.body, jobCard, '$', false)).toEqual([]);
  });

  it('AC-09-44: 押题开关关闭时 POST /job-cards/{id}/questions 为 403 FEATURE_DISABLED，与 respond.ts 一致', async () => {
    // 通用 ROUTES 桩也登记了这条 POST 并回 202。把 prep handlers 放前面，才打到开关检查。
    server.use(...prepHandlers);
    mockPrep.setQuestionsEnabled(false);
    const cfg = await call('GET', '/config/public');
    expect(cfg.body.feature_questions_enabled).toBe(false);
    const id = '00000000-0000-4000-8000-000000000099';
    const questionsSchema = responseSchema('/job-cards/{jobCardId}/questions', 'post', 403);
    for (const scenario of [undefined, 'ok'] as const) {
      const res = await call('POST', `/job-cards/${id}/questions`, scenario);
      expect(res.status).toBe(403);
      expect(res.status).toBe(ERROR_STATUS.FEATURE_DISABLED);
      expect(res.body.code).toBe('FEATURE_DISABLED');
      expect(validate(res.body, questionsSchema)).toEqual([]);
    }
    expect(ERROR_STATUS.FEATURE_DISABLED).toBe(statusOf('FEATURE_DISABLED'));
  });
});
