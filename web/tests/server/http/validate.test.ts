import { describe, expect, it } from 'vitest';
import { asObject, int, isUuid, oneOf, optStr, str, strArray, uuid } from '@/server/http/validate';

const reason = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as { details?: { reason?: string } }).details?.reason;
  }
  return undefined;
};

describe('validate', () => {
  it('asObject', () => {
    expect(asObject({ a: 1 })).toEqual({ a: 1 });
    expect(reason(() => asObject([]))).toBe('must_be_object');
    expect(reason(() => asObject(null))).toBe('must_be_object');
  });
  it('uuid', () => {
    const id = '123e4567-e89b-12d3-a456-426614174000';
    expect(isUuid(id)).toBe(true);
    expect(uuid(id, 'id')).toBe(id);
    expect(reason(() => uuid('x', 'id'))).toBe('must_be_uuid');
  });
  it('str with trim and length counted by code points', () => {
    expect(str('  ab ', 'n', { trim: true })).toBe('ab');
    expect(str('😀😀', 'n', { max: 2 })).toBe('😀😀');
    expect(reason(() => str('', 'n', { min: 1 }))).toBe('min_length_1');
    expect(reason(() => str('abc', 'n', { max: 2 }))).toBe('max_length_2');
    expect(reason(() => str(1, 'n'))).toBe('must_be_string');
    expect(optStr(undefined, 'n')).toBeUndefined();
  });
  it('oneOf', () => {
    expect(oneOf('a', 'f', ['a', 'b'] as const)).toBe('a');
    expect(reason(() => oneOf('c', 'f', ['a', 'b']))).toBe('invalid_enum');
  });
  it('int accepts numeric strings and checks range', () => {
    expect(int('3', 'n')).toBe(3);
    expect(reason(() => int(1.5, 'n'))).toBe('must_be_integer');
    expect(reason(() => int(0, 'n', { min: 1 }))).toBe('min_1');
    expect(reason(() => int(9, 'n', { max: 8 }))).toBe('max_8');
  });
  it('strArray', () => {
    expect(strArray(['a'], 'tags', 2, 5)).toEqual(['a']);
    expect(reason(() => strArray('a', 'tags', 2, 5))).toBe('must_be_array');
    expect(reason(() => strArray(['a', 'b', 'c'], 'tags', 2, 5))).toBe('max_items_2');
    expect(reason(() => strArray(['abcdef'], 'tags', 2, 5))).toBe('max_length_5');
  });
});
