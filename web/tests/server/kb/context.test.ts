import { afterEach, describe, expect, it } from 'vitest';
import type { Deps } from '@/server/kb/context';
import { MockEmbedder } from '@/server/kb/embed';
import { MockLlm } from '@/server/kb/llm';
import {
  getDeps,
  optionalUser,
  registerDepsFactory,
  requireUser,
  setDeps,
} from '@/server/kb/context';
import type { Repo } from '@/server/kb/repo/types';

const profiles: Record<string, { status: string } | null> = {
  u1: { status: 'active' },
  u2: { status: 'disabled' },
};
const repo = {
  getProfile: async (u: string) => profiles[u] ?? null,
} as unknown as Repo;
const clock = { now: () => new Date('2026-10-23T00:00:00Z') };
const embedder = new MockEmbedder();
const llm = new MockLlm();
const deps: Deps = {
  repo,
  clock,
  tokens: { verify: async (t: string) => ({ t1: 'u1', t2: 'u2', t3: 'nobody' })[t] ?? null },
  rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
  embedder,
  llm,
};
const req = (token?: string) =>
  new Request('http://x/', token ? { headers: { authorization: `Bearer ${token}` } } : {});

afterEach(() => {
  setDeps(null);
  registerDepsFactory(null);
});

describe('optionalUser', () => {
  it('no token → null', async () => {
    expect(await optionalUser(req(), deps)).toBeNull();
  });
  it('invalid token → 401', async () => {
    await expect(optionalUser(req('bad'), deps)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });
  it('valid token → uid', async () => {
    expect(await optionalUser(req('t1'), deps)).toBe('u1');
  });
});

describe('requireUser', () => {
  it('no token → 401', async () => {
    await expect(requireUser(req(), deps)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });
  it('missing profile → 401', async () => {
    await expect(requireUser(req('t3'), deps)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });
  it('disabled → 403 ACCOUNT_DISABLED', async () => {
    await expect(requireUser(req('t2'), deps)).rejects.toMatchObject({
      code: 'ACCOUNT_DISABLED',
      status: 403,
    });
  });
  it('ok → ctx', async () => {
    expect(await requireUser(req('t1'), deps)).toEqual({
      repo,
      clock,
      userId: 'u1',
      embedder,
      llm,
      rateLimit: deps.rateLimit,
    });
  });
});

describe('getDeps', () => {
  it('nothing injected or registered → INTERNAL_ERROR', () => {
    expect(() => getDeps()).toThrow(expect.objectContaining({ code: 'INTERNAL_ERROR' }));
  });
  it('injected deps win over factory', () => {
    registerDepsFactory(() => ({ ...deps }));
    setDeps(deps);
    expect(getDeps()).toBe(deps);
  });
  it('uses registered factory and passes req', () => {
    let seen: Request | undefined;
    registerDepsFactory((r) => {
      seen = r;
      return deps;
    });
    const r = req();
    expect(getDeps(r)).toBe(deps);
    expect(seen).toBe(r);
  });
  it('factory error → INTERNAL_ERROR', () => {
    registerDepsFactory(() => {
      throw new Error('missing env');
    });
    expect(() => getDeps()).toThrow(expect.objectContaining({ code: 'INTERNAL_ERROR' }));
  });
});
