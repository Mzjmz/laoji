/**
 * Q21-04 / AC-G-13：respond.ts 的 ERROR_STATUS 键集合和 HTTP 状态
 * 与 api/openapi.yaml info.x-error-codes 完全一致。
 * 不一致时改 ERROR_STATUS，不改 openapi。
 */
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import type { components } from '@/api/generated/schema';
import { ERROR_STATUS, type ErrorCode } from '@/server/http/respond';

type Spec = {
  info: {
    'x-error-codes': Record<string, unknown>;
  };
};

type Eq<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type _Pin = Eq<ErrorCode, components['schemas']['Error']['code']>;

const OPENAPI = path.resolve(__dirname, '../../../api/openapi.yaml');

function statusOf(code: string, value: unknown): number {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599) {
    return value;
  }
  if (typeof value === 'string') {
    const matched = /^(\d{3})(?:\s|$)/.exec(value);
    if (matched?.[1]) return Number(matched[1]);
  }
  throw new Error(`no x-error-codes status for ${code}`);
}

function xErrorCodes(spec: Spec): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [code, value] of Object.entries(spec.info['x-error-codes'])) {
    out[code] = statusOf(code, value);
  }
  return out;
}

function mapStatus(code: string): number | undefined {
  if (!Object.prototype.hasOwnProperty.call(ERROR_STATUS, code)) return undefined;
  return ERROR_STATUS[code as keyof typeof ERROR_STATUS];
}

describe('AC-G-13 ERROR_STATUS 对齐 openapi x-error-codes', () => {
  const spec = parse(fs.readFileSync(OPENAPI, 'utf8')) as Spec;
  const fromSpec = xErrorCodes(spec);

  it('AC-G-13：键集合与 openapi x-error-codes 完全相同', () => {
    const specKeys = Object.keys(fromSpec).sort();
    const mapKeys = Object.keys(ERROR_STATUS).sort();
    expect(mapKeys.filter((code) => !specKeys.includes(code))).toEqual([]);
    expect(specKeys.filter((code) => !mapKeys.includes(code))).toEqual([]);
    expect(mapKeys).toEqual(specKeys);
  });

  it('AC-G-13：每个错误码的 HTTP 状态与 x-error-codes 相同', () => {
    const mismatches = Object.keys(fromSpec)
      .filter((code) => mapStatus(code) !== fromSpec[code])
      .map((code) => `${code}: map ${mapStatus(code)} spec ${fromSpec[code]}`);
    expect(mismatches).toEqual([]);
    expect(Object.keys(fromSpec).length).toBeGreaterThan(0);
  });

  it('AC-G-13：ErrorCode 等于生成类型 components.schemas.Error.code', () => {
    const pin: _Pin = true;
    expect(pin).toBe(true);
  });
});
