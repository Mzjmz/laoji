import { invalid } from '@/server/http/respond';

/** 轻量校验工具（zod 4.6.7 已获批引入，后续新接口可直接用 zod；此处保持不变以免返工）。 */
export type Obj = Record<string, unknown>;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function asObject(v: unknown, field = 'body'): Obj {
  if (typeof v !== 'object' || v === null || Array.isArray(v))
    throw invalid(field, 'must_be_object');
  return v as Obj;
}
export function isUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID_RE.test(v);
}
export function uuid(v: unknown, field: string): string {
  if (!isUuid(v)) throw invalid(field, 'must_be_uuid');
  return v;
}
export function str(
  v: unknown,
  field: string,
  o: { min?: number; max?: number; trim?: boolean } = {},
): string {
  if (typeof v !== 'string') throw invalid(field, 'must_be_string');
  const s = o.trim ? v.trim() : v;
  const len = [...s].length;
  if (o.min !== undefined && len < o.min) throw invalid(field, `min_length_${o.min}`);
  if (o.max !== undefined && len > o.max) throw invalid(field, `max_length_${o.max}`);
  return s;
}
export function optStr(
  v: unknown,
  field: string,
  o: { min?: number; max?: number; trim?: boolean } = {},
): string | undefined {
  return v === undefined ? undefined : str(v, field, o);
}
export function oneOf<T extends string>(v: unknown, field: string, values: readonly T[]): T {
  if (typeof v !== 'string' || !(values as readonly string[]).includes(v))
    throw invalid(field, 'invalid_enum');
  return v as T;
}
export function int(v: unknown, field: string, o: { min?: number; max?: number } = {}): number {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isInteger(n)) throw invalid(field, 'must_be_integer');
  if (o.min !== undefined && n < o.min) throw invalid(field, `min_${o.min}`);
  if (o.max !== undefined && n > o.max) throw invalid(field, `max_${o.max}`);
  return n;
}
export function strArray(v: unknown, field: string, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(v)) throw invalid(field, 'must_be_array');
  if (v.length > maxItems) throw invalid(field, `max_items_${maxItems}`);
  return v.map((x, i) => str(x, `${field}[${i}]`, { max: maxLen }));
}
