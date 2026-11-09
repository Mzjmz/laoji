import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  ERROR_CODES,
  ERROR_STATUS,
  HttpError,
  errorResponse,
  handle,
  invalid,
  json,
  noContent,
  notFound,
  readJson,
} from '@/server/http/respond';

describe('HttpError.status', () => {
  it('maps known codes', () => {
    expect(new HttpError('VALIDATION_ERROR', 'x').status).toBe(400);
    expect(new HttpError('UNAUTHORIZED', 'x').status).toBe(401);
    expect(new HttpError('NOT_FOUND', 'x').status).toBe(404);
    expect(new HttpError('STATE_CONFLICT', 'x').status).toBe(409);
    expect(new HttpError('RATE_LIMITED', 'x').status).toBe(429);
  });
  it('maps every ErrorCode; only INTERNAL_ERROR is 500', () => {
    expect(ERROR_CODES).toHaveLength(29);
    for (const code of ERROR_CODES) {
      const s = new HttpError(code, 'x').status;
      expect(s, code).toBe(ERROR_STATUS[code]);
      expect(s >= 400 && s < 600, code).toBe(true);
      if (code !== 'INTERNAL_ERROR') expect(s, code).not.toBe(500);
    }
    expect(new HttpError('INTERNAL_ERROR', 'x').status).toBe(500);
    expect(new HttpError('GONE', 'x').status).toBe(410);
  });
});

describe('errorResponse', () => {
  it('serialises HttpError with details, request id and headers', async () => {
    const res = errorResponse(
      new HttpError('RATE_LIMITED', '太频繁', { limit: 120 }, { 'retry-after': '5' }),
      'rid-1',
    );
    expect(res.status).toBe(429);
    expect(res.headers.get('x-request-id')).toBe('rid-1');
    expect(res.headers.get('retry-after')).toBe('5');
    expect(await res.json()).toEqual({
      code: 'RATE_LIMITED',
      message: '太频繁',
      details: { limit: 120 },
      request_id: 'rid-1',
    });
  });
  it('hides unknown errors as INTERNAL_ERROR and logs the redacted cause', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = errorResponse(new Error('secret'), 'rid-2');
    expect(res.status).toBe(500);
    const body = (await res.json()) as { code: string; message: string; error?: unknown };
    expect(body.code).toBe('INTERNAL_ERROR');
    expect(body.message).not.toContain('secret');
    expect(body.error).toBeUndefined();
    expect(spy.mock.calls).toEqual([
      [
        JSON.stringify({
          request_id: 'rid-2',
          code: 'INTERNAL_ERROR',
          error_name: 'Error',
        }),
      ],
    ]);
    spy.mockRestore();
  });

  it('INTERNAL_ERROR log carries route and error name and omits email and bearer token', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const email = 'person@example.com';
    const token = 'super-secret-token-value';
    const headerSecret = 'header-secret-value';
    const cookieSecret = 'cookie-secret-value';
    const bodySecret = 'body-secret-value';
    const querySecret = 'query-secret-value';
    const fileId = '11111111-1111-4111-8111-111111111111';
    const wrapped = handle(async () => {
      throw new TypeError(`boom ${email} Bearer ${token}\nsecond-line-secret`);
    });
    const res = await wrapped(
      new Request(`http://x/api/v1/files/${fileId}?q=${querySecret}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${headerSecret}`, cookie: `sid=${cookieSecret}` },
        body: bodySecret,
      }),
      {},
    );
    expect(res.status).toBe(500);
    const body = (await res.json()) as { code: string; message: string };
    expect(body.code).toBe('INTERNAL_ERROR');
    expect(body.message).not.toContain(email);
    expect(body.message).not.toContain(token);
    const line = String(spy.mock.calls[0]?.[0]);
    const logged = JSON.parse(line) as {
      code: string;
      route: string;
      error_name: string;
    };
    expect(logged.code).toBe('INTERNAL_ERROR');
    expect(logged.route).toBe('DELETE /api/v1/files/:id');
    expect(logged.error_name).toBe('TypeError');
    expect(logged).not.toHaveProperty('error_message');
    expect(line).not.toContain(fileId);
    expect(line).not.toContain('boom');
    expect(line).not.toContain(email);
    expect(line).not.toContain(token);
    expect(line).not.toContain(headerSecret);
    expect(line).not.toContain(cookieSecret);
    expect(line).not.toContain(bodySecret);
    expect(line).not.toContain(querySecret);
    expect(line).not.toContain('second-line-secret');
    spy.mockClear();
    const uuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const tokenSeg = 'abcdef0123456789';
    await wrapped(new Request(`http://x/api/internal/jobs/${uuid}/99/${tokenSeg}`), {});
    const internal = JSON.parse(String(spy.mock.calls[0]?.[0])) as { route: string };
    expect(internal.route).toBe('GET /api/internal/jobs/:id/:id/:id');
    expect(String(spy.mock.calls[0]?.[0])).not.toContain(uuid);
    expect(String(spy.mock.calls[0]?.[0])).not.toContain(tokenSeg);
    spy.mockClear();
    await wrapped(new Request('http://x/api/v1/files/short-slug', { method: 'DELETE' }), {});
    const registered = JSON.parse(String(spy.mock.calls[0]?.[0])) as { route: string };
    expect(registered.route).toBe('DELETE /api/v1/files/:id');
    spy.mockClear();
    await wrapped(new Request('http://x/api/v1/prep/interview-questions'), {});
    const words = JSON.parse(String(spy.mock.calls[0]?.[0])) as { route: string };
    expect(words.route).toBe('GET /api/v1/prep/interview-questions');
    spy.mockRestore();
  });

  it('INTERNAL_ERROR logs db_code only for a db error message', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    errorResponse(Object.assign(new Error('db error 23505'), { code: 'IGNORED' }), 'rid-3');
    const logged = JSON.parse(String(spy.mock.calls[0]?.[0])) as Record<string, unknown>;
    expect(logged.db_code).toBe('23505');
    expect(logged.error_code).toBeUndefined();
    expect(logged).not.toHaveProperty('error_message');
    expect(JSON.stringify(logged)).not.toContain('db error');
    spy.mockClear();
    errorResponse(Object.assign(new Error(`${'A'.repeat(240)}\nTAIL`), { code: '23505' }), 'rid-4');
    const dumped = JSON.stringify(spy.mock.calls);
    expect(dumped).not.toMatch(/db_code|error_code|23505|TAIL/);
    expect(dumped).not.toContain('A'.repeat(40));
    spy.mockClear();
    const code40 = 'a'.repeat(40);
    errorResponse(new Error(`db error ${code40}`), 'rid-5');
    const logged40 = JSON.parse(String(spy.mock.calls[0]?.[0])) as Record<string, unknown>;
    expect(logged40.db_code).toBe(code40);
    expect(JSON.stringify(logged40)).not.toContain('db error');
    spy.mockClear();
    const code41 = 'b'.repeat(41);
    errorResponse(new Error(`db error ${code41}`), 'rid-6');
    const logged41 = JSON.parse(String(spy.mock.calls[0]?.[0])) as Record<string, unknown>;
    expect(logged41.db_code).toBeUndefined();
    expect(JSON.stringify(logged41)).not.toContain(code41.slice(0, 40));
    expect(JSON.stringify(logged41)).not.toContain(code41);
    expect(JSON.stringify(logged41)).not.toContain('db error');
    spy.mockClear();
    errorResponse(new Error('db error a'), 'rid-7');
    const logged1 = JSON.parse(String(spy.mock.calls[0]?.[0])) as Record<string, unknown>;
    expect(logged1.db_code).toBe('a');
    expect(logged1.error_code).toBeUndefined();
    expect(JSON.stringify(logged1)).not.toContain('db error');
    spy.mockClear();
    errorResponse(
      Object.assign(new Error('db error a extra'), { code: 'UNIQUE_VIOLATION' }),
      'rid-8',
    );
    const loggedExtra = JSON.parse(String(spy.mock.calls[0]?.[0])) as Record<string, unknown>;
    expect(loggedExtra.db_code).toBeUndefined();
    expect(loggedExtra.error_code).toBeUndefined();
    expect(JSON.stringify(loggedExtra)).not.toContain('UNIQUE_VIOLATION');
    expect(JSON.stringify(loggedExtra)).not.toContain('db error');
    spy.mockRestore();
  });

  it('db_code extractor uses {1,40} and has no uncapped pattern', () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, '../../../src/server/http/respond.ts'),
      'utf8',
    );
    const start = src.indexOf('function internalErrorLog');
    const end = src.indexOf('export function handle');
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const extractor = src.slice(start, end);
    expect(extractor).toContain('/^db error ([\\w-]{1,40})$/');
    expect(src.match(/\/\^db error [^/]*\//g)).toEqual(['/^db error ([\\w-]{1,40})$/']);
    expect(extractor).not.toContain('[\\w-]+');
    expect(extractor).not.toContain('[\\w-]*');
    expect(src).not.toContain('[\\w-]+');
    expect(extractor).not.toMatch(/\[A-Z/);
    expect(extractor).not.toContain('.code');
    expect(extractor).not.toContain('error_code');
  });
});

describe('helpers', () => {
  it('notFound / invalid', () => {
    expect(notFound().code).toBe('NOT_FOUND');
    const e = invalid('name', 'required');
    expect(e.code).toBe('VALIDATION_ERROR');
    expect(e.details).toEqual({ field: 'name', reason: 'required' });
  });
  it('json / noContent', async () => {
    const r = json({ a: 1 }, 201);
    expect(r.status).toBe(201);
    expect(await r.json()).toEqual({ a: 1 });
    expect(noContent().status).toBe(204);
  });
});

describe('readJson', () => {
  const req = (body: string) => new Request('http://x/', { method: 'POST', body });
  it('parses json', async () => {
    expect(await readJson(req('{"a":1}'))).toEqual({ a: 1 });
  });
  it('empty body: required unless optional', async () => {
    await expect(readJson(req(' '))).rejects.toMatchObject({ details: { reason: 'required' } });
    expect(await readJson(req(''), true)).toEqual({});
  });
  it('invalid json', async () => {
    await expect(readJson(req('{'))).rejects.toMatchObject({ details: { reason: 'invalid_json' } });
  });
});

describe('handle', () => {
  it('passes through responses and converts thrown errors', async () => {
    const ok = handle(async () => json({ ok: true }));
    expect((await ok(new Request('http://x/'), {})).status).toBe(200);
    const bad = handle(async () => {
      throw notFound();
    });
    const res = await bad(new Request('http://x/'), {});
    expect(res.status).toBe(404);
    expect(res.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
  });
});
