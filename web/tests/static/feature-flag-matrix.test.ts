/**
 * T53-05：docs/qa/feature-flag-matrix.md 与 openapi、开关默认值、错误码映射一致。
 * 只读。不改默认值。
 */
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { COPY, ERROR_TABLE } from '@/lib/generated/error-map';
import { resolveError, type ErrorCode } from '@/lib/errors';
import { ERROR_STATUS } from '@/server/http/respond';
import { PUBLIC_CONFIG_WHITELIST } from '@/server/kb/services/config';
import { TEST_CONFIG_KEYS, type TestConfigKey } from '@/server/testConfig/keys';

const REPO = path.resolve(__dirname, '../../..');
const MATRIX = path.join(REPO, 'docs/qa/feature-flag-matrix.md');
const OPENAPI = path.join(REPO, 'api/openapi.yaml');
const MIGRATIONS = path.join(REPO, 'supabase/migrations');
const MEMORY = path.join(REPO, 'web/src/server/kb/repo/memory.ts');
const FIXTURES = path.join(REPO, 'web/src/mocks/fixtures.ts');
const FLAGS = path.join(REPO, 'web/src/server/prep/flags.ts');
const QUESTIONS = path.join(REPO, 'web/src/server/prep/questions-service.ts');
const UPLOAD = path.join(REPO, 'web/src/server/resume/upload-pipeline.ts');
const TRUTH = path.join(REPO, 'web/src/server/prep/truth-strategy.ts');
const ERROR_JSON = path.join(REPO, 'docs/spec/error-codes.json');

const HEADER = [
  'key',
  'default',
  'source',
  'public',
  'disabled_status',
  'disabled_code',
  'grey_keys',
  'openapi_op',
] as const;

const COPY_KEY = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;
const EMPTY = new Set(['—', '-', '']);

type Source = 'public_config' | 'system_config';
type Row = {
  key: string;
  defaultValue: boolean;
  source: Source;
  exposed: boolean;
  disabledStatus: number | null;
  disabledCode: string | null;
  greyKeys: string[];
  method: string | null;
  opPath: string | null;
};

type Seed = { table: Source; value: boolean };
type ErrorSpec = { code: string; status: number; keys: string[] };

function splitRow(line: string): string[] {
  const body = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return body.split('|').map((cell) => cell.trim());
}

function blank(cell: string): boolean {
  return EMPTY.has(cell);
}

function parseBool(cell: string, label: string): boolean {
  if (cell === 'true') return true;
  if (cell === 'false') return false;
  throw new Error(`${label} is not true or false: ${cell}`);
}

function parseMatrix(md: string): Row[] {
  const start = md.indexOf('## 开关表');
  if (start < 0) throw new Error('missing 开关表');
  const rest = md.slice(start);
  const next = rest.indexOf('\n## ', '## 开关表'.length);
  const section = next < 0 ? rest : rest.slice(0, next);
  const lines = section.split(/\r?\n/).filter((line) => line.trim().startsWith('|'));
  const header = splitRow(lines[0] ?? '');
  if (header.join('|') !== HEADER.join('|')) throw new Error(`header ${header.join('|')}`);
  const rows: Row[] = [];
  for (const line of lines.slice(1)) {
    const cells = splitRow(line);
    if (cells.every((cell) => /^:?-+:?$/.test(cell))) continue;
    if (cells.length !== HEADER.length) throw new Error(`bad row ${line}`);
    const [key, rawDefault, source, exposed, status, code, grey, op] = cells;
    if (!key || (source !== 'public_config' && source !== 'system_config')) {
      throw new Error(`bad source ${line}`);
    }
    const greyKeys = blank(grey ?? '')
      ? []
      : (grey ?? '')
          .split(',')
          .map((item) => item.trim())
          .filter((item) => item.length > 0);
    let method: string | null = null;
    let opPath: string | null = null;
    if (!blank(op ?? '')) {
      const matched = /^(GET|POST|PATCH|PUT|DELETE)\s+(\/\S+)$/.exec(op ?? '');
      if (!matched?.[1] || !matched[2]) throw new Error(`bad openapi_op ${op}`);
      method = matched[1].toLowerCase();
      opPath = matched[2];
    }
    rows.push({
      key,
      defaultValue: parseBool(rawDefault ?? '', key),
      source,
      exposed: exposed === 'yes',
      disabledStatus: blank(status ?? '') ? null : Number(status),
      disabledCode: blank(code ?? '') ? null : (code ?? ''),
      greyKeys,
      method,
      opPath,
    });
  }
  return rows;
}

function asRec(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stringsOf(value: unknown, out: string[]): void {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const item of value) stringsOf(item, out);
  else {
    const rec = asRec(value);
    if (rec) for (const item of Object.values(rec)) stringsOf(item, out);
  }
}

function statusOf(value: unknown): number {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string') {
    const matched = /^(\d{3})(?:\s|$)/.exec(value);
    if (matched?.[1]) return Number(matched[1]);
  }
  return NaN;
}

function publicProps(spec: Record<string, unknown>): Record<string, unknown> {
  const properties = asRec(
    asRec(
      asRec(asRec(asRec(asRec(asRec(spec.paths)?.['/config/public'])?.get)?.responses)?.['200'])
        ?.content,
    )?.['application/json'],
  )?.schema;
  const props = asRec(asRec(properties)?.properties);
  if (!props) throw new Error('missing public config properties');
  return props;
}

function hasResponse(
  spec: Record<string, unknown>,
  opPath: string,
  method: string,
  status: number,
): boolean {
  const op = asRec(asRec(asRec(spec.paths)?.[opPath])?.[method]);
  const responses = asRec(op?.responses);
  return !!responses && Object.prototype.hasOwnProperty.call(responses, String(status));
}

function seedsOf(): Map<string, Seed> {
  const out = new Map<string, Seed>();
  const files = fs
    .readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith('.sql'))
    .sort();
  for (const name of files) {
    const sql = fs.readFileSync(path.join(MIGRATIONS, name), 'utf8').replace(/--[^\n]*/g, '');
    const inserts = /insert into (public_config|system_config) values([\s\S]*?);/g;
    for (const block of sql.matchAll(inserts)) {
      const table = block[1] === 'public_config' ? 'public_config' : 'system_config';
      const pairs = /\('([a-z0-9_]+)'\s*,\s*'(true|false)'\)/g;
      for (const pair of (block[2] ?? '').matchAll(pairs)) {
        const key = pair[1];
        if (!key || !pair[2]) continue;
        out.set(key, { table, value: pair[2] === 'true' });
      }
    }
  }
  return out;
}

function isFlagKey(key: string): boolean {
  return (
    key.startsWith('feature_') || key === 'resume_upload_enabled' || key === 'wechat_login_enabled'
  );
}

function memoryBool(src: string, key: string): boolean | null {
  const special: Record<string, RegExp> = {
    feature_questions_enabled: /featureQuestionsEnabled\s*=\s*(true|false)/,
    feature_p1_1b_enabled: /featureP1bEnabled\s*=\s*(true|false)/,
    feature_p1_1d_enabled: /featureP1dEnabled\s*=\s*(true|false)/,
  };
  const matched = (special[key] ?? new RegExp(`\\b${key}\\s*:\\s*(true|false)`)).exec(src);
  if (matched?.[1] !== 'true' && matched?.[1] !== 'false') return null;
  return matched[1] === 'true';
}

function fixtureBools(src: string): Record<string, boolean> {
  const at = src.indexOf('getPublicConfig:');
  if (at < 0) throw new Error('missing getPublicConfig stub');
  const out: Record<string, boolean> = {};
  for (const matched of src.slice(at, at + 400).matchAll(/([a-z0-9_]+):\s*(true|false)/g)) {
    const key = matched[1];
    if (key && matched[2]) out[key] = matched[2] === 'true';
  }
  return out;
}

function errorRows(json: { errors?: ErrorSpec[] }, code: string): ErrorSpec[] {
  return (json.errors ?? []).filter((row) => row.code === code);
}

describe('T53-05 功能开关矩阵', () => {
  const rows = parseMatrix(fs.readFileSync(MATRIX, 'utf8'));
  const spec = parse(fs.readFileSync(OPENAPI, 'utf8')) as Record<string, unknown>;
  const texts: string[] = [];
  stringsOf(spec, texts);
  const xcodes = asRec(asRec(spec.info)?.['x-error-codes']) ?? {};
  const props = publicProps(spec);
  const seeded = seedsOf();
  const memory = fs.readFileSync(MEMORY, 'utf8');
  const fixtures = fixtureBools(fs.readFileSync(FIXTURES, 'utf8'));
  const flagsSrc = fs.readFileSync(FLAGS, 'utf8');
  const questionsSrc = fs.readFileSync(QUESTIONS, 'utf8');
  const uploadSrc = fs.readFileSync(UPLOAD, 'utf8');
  const truthSrc = fs.readFileSync(TRUTH, 'utf8');
  const errorJson = JSON.parse(fs.readFileSync(ERROR_JSON, 'utf8')) as {
    copy?: Record<string, string>;
    errors?: ErrorSpec[];
  };

  it('表覆盖 feature_*、resume_upload_enabled、wechat_login_enabled，且与种子一致', () => {
    const tableKeys = rows.map((row) => row.key);
    expect(new Set(tableKeys).size).toBe(tableKeys.length);
    const seededFlags = [...seeded.keys()].filter(isFlagKey).sort();
    expect([...tableKeys].sort()).toEqual(seededFlags);
    const mismatches = rows
      .filter((row) => {
        const seed = seeded.get(row.key);
        return !seed || seed.table !== row.source || seed.value !== row.defaultValue;
      })
      .map((row) => row.key);
    expect(mismatches).toEqual([]);
  });

  it('默认值与 TEST_CONFIG_KEYS、MemoryRepo、公开配置桩一致', () => {
    const mismatches: string[] = [];
    for (const row of rows) {
      if (Object.prototype.hasOwnProperty.call(TEST_CONFIG_KEYS, row.key)) {
        const specKey = TEST_CONFIG_KEYS[row.key as TestConfigKey];
        if (specKey.kind !== 'bool' || specKey.default !== row.defaultValue) {
          mismatches.push(`${row.key} test-config`);
        }
        if (specKey.source !== row.source) mismatches.push(`${row.key} source`);
      } else if (row.key !== 'wechat_login_enabled') {
        mismatches.push(`${row.key} missing test-config`);
      }
      if (memoryBool(memory, row.key) !== row.defaultValue) mismatches.push(`${row.key} memory`);
      if (row.exposed && fixtures[row.key] !== row.defaultValue) {
        mismatches.push(`${row.key} fixture`);
      }
    }
    const configured = Object.keys(TEST_CONFIG_KEYS).filter(isFlagKey);
    for (const key of configured) {
      if (!rows.some((row) => row.key === key)) mismatches.push(`${key} not in table`);
    }
    expect(mismatches).toEqual([]);
    expect(Object.prototype.hasOwnProperty.call(TEST_CONFIG_KEYS, 'wechat_login_enabled')).toBe(
      false,
    );
  });

  it('公开字段、openapi 操作与错误码映射跟表一致', () => {
    const mismatches: string[] = [];
    const featureNote = xcodes.FEATURE_DISABLED;
    if (typeof featureNote !== 'string' || !featureNote.includes('RESUME_UPLOAD_DISABLED')) {
      mismatches.push('FEATURE_DISABLED note');
    }
    for (const row of rows) {
      const prop = asRec(props[row.key]);
      if (row.exposed) {
        if (prop?.type !== 'boolean') mismatches.push(`${row.key} openapi type`);
        if (
          !PUBLIC_CONFIG_WHITELIST.includes(row.key as (typeof PUBLIC_CONFIG_WHITELIST)[number])
        ) {
          mismatches.push(`${row.key} whitelist`);
        }
      } else if (prop || PUBLIC_CONFIG_WHITELIST.includes(row.key as never)) {
        mismatches.push(`${row.key} leaked`);
      }
      if (row.disabledCode) {
        if (row.disabledStatus !== 403) mismatches.push(`${row.key} status`);
        if (statusOf(xcodes[row.disabledCode]) !== row.disabledStatus) {
          mismatches.push(`${row.key} x-error-codes`);
        }
        if (!Object.prototype.hasOwnProperty.call(ERROR_STATUS, row.disabledCode)) {
          mismatches.push(`${row.key} ERROR_STATUS missing`);
        } else if (
          ERROR_STATUS[row.disabledCode as keyof typeof ERROR_STATUS] !== row.disabledStatus
        ) {
          mismatches.push(`${row.key} ERROR_STATUS`);
        }
        if (!row.method || !row.opPath || !hasResponse(spec, row.opPath, row.method, 403)) {
          mismatches.push(`${row.key} openapi response`);
        }
        if (
          !texts.some((text) => text.includes(row.key) && text.includes(row.disabledCode ?? ''))
        ) {
          mismatches.push(`${row.key} openapi text`);
        }
        const mapped = ERROR_TABLE.filter((item) => item.code === row.disabledCode);
        const specRows = errorRows(errorJson, row.disabledCode);
        const mappedKeys = mapped.flatMap((item) => item.keys);
        const specKeys = specRows.flatMap((item) => item.keys);
        if (mapped.length === 0 || specRows.some((item) => item.status !== row.disabledStatus)) {
          mismatches.push(`${row.key} error table`);
        }
        for (const grey of row.greyKeys) {
          if (!mappedKeys.some((key) => key === grey) || !specKeys.some((key) => key === grey)) {
            mismatches.push(`${row.key} ${grey}`);
          }
        }
        const resolved = resolveError({ code: row.disabledCode as ErrorCode, message: '' });
        if (!row.greyKeys.includes(resolved.key))
          mismatches.push(`${row.key} resolve ${resolved.key}`);
      } else if (
        texts.some(
          (text) =>
            text.includes(row.key) &&
            (text.includes('FEATURE_DISABLED') || text.includes('RESUME_UPLOAD_DISABLED')),
        )
      ) {
        mismatches.push(`${row.key} unexpected error`);
      }
      for (const grey of row.greyKeys) {
        if (!COPY_KEY.test(grey) || !(grey in COPY) || !errorJson.copy?.[grey]) {
          mismatches.push(`${row.key} copy ${grey}`);
        }
      }
    }
    for (const key of PUBLIC_CONFIG_WHITELIST) {
      if (isFlagKey(key) && !rows.some((row) => row.key === key && row.exposed)) {
        mismatches.push(`${key} whitelist extra`);
      }
    }
    expect(mismatches).toEqual([]);
  });

  it('关闭错误只挂在表里写了错误码的键上', () => {
    const questions = rows.find((row) => row.disabledCode === 'FEATURE_DISABLED');
    const resume = rows.find((row) => row.disabledCode === 'RESUME_UPLOAD_DISABLED');
    expect(questions?.key).toBe('feature_questions_enabled');
    expect(resume?.key).toBe('resume_upload_enabled');
    expect(flagsSrc).toContain(`feature: '${questions?.key}'`);
    expect(flagsSrc).toContain("HttpError('FEATURE_DISABLED'");
    expect(questionsSrc).toContain(`feature: '${questions?.key}'`);
    expect(questionsSrc).toContain("HttpError('FEATURE_DISABLED'");
    expect(uploadSrc).toContain(`apiError(403, 'RESUME_UPLOAD_DISABLED'`);
    expect(uploadSrc).toContain(`getConfigBool('${resume?.key}')`);
    expect(truthSrc).not.toContain('FEATURE_DISABLED');
    expect(truthSrc).not.toContain('RESUME_UPLOAD_DISABLED');
    expect(truthSrc).toContain('feature_p1_1b_enabled');
    expect(truthSrc).toContain('feature_p1_1d_enabled');
  });
});
