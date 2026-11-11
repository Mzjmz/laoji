import { afterEach, describe, expect, it, vi } from 'vitest';
import { POST as claim } from '@/app/api/internal/bridge/claim/route';
import { POST as complete } from '@/app/api/internal/bridge/jobs/[id]/complete/route';
import { BRIDGE_TOTAL_LIMIT_MS, MemoryBridgeRepo } from '@/server/bridge/repo';
import type { Env } from '@/server/testConfig/env';

const TOKEN = 'bridge-token-b4-secret';
const COOKIE = 'sb-access-token=session-secret-b4';
const CLAIM = 'http://localhost/api/internal/bridge/claim';

function doneUrl(id: string): string {
  return `http://localhost/api/internal/bridge/jobs/${id}/complete`;
}

function harness() {
  let t = Date.parse('2026-10-28T00:00:00.000Z');
  const repo = new MemoryBridgeRepo(() => new Date(t));
  const deps = { env: { APP_ENV: 'dev', LLM_BRIDGE_TOKEN: TOKEN } as Env, repo };
  return {
    repo,
    deps,
    advance(ms: number) {
      t += ms;
    },
  };
}

function headers(worker: string | null, token: string | null): Headers {
  const h = new Headers();
  if (token !== null) h.set('authorization', `Bearer ${token}`);
  if (worker !== null) h.set('x-bridge-worker', worker);
  h.set('cookie', COOKIE);
  return h;
}

function claimReq(worker: string | null, token: string | null = TOKEN): Request {
  return new Request(CLAIM, { method: 'POST', headers: headers(worker, token) });
}

function doneReq(
  id: string,
  body: unknown,
  worker: string | null,
  token: string | null = TOKEN,
): Request {
  return new Request(doneUrl(id), {
    method: 'POST',
    headers: headers(worker, token),
    body: JSON.stringify(body),
  });
}

async function textOf(res: Response): Promise<string> {
  return res.text();
}

function prodProxy(app: string | undefined, vercel?: string): { env: Env; reads: () => number } {
  let reads = 0;
  const env = new Proxy(
    { APP_ENV: app, VERCEL_ENV: vercel } as Record<string, string | undefined>,
    {
      get(target, prop, receiver) {
        if (prop === 'LLM_BRIDGE_TOKEN') reads += 1;
        return Reflect.get(target, prop, receiver);
      },
    },
  ) as Env;
  return { env, reads: () => reads };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('POST /api/internal/bridge', () => {
  it('生产 404，并且不读令牌', async () => {
    const shapes = [
      prodProxy('production'),
      prodProxy(undefined),
      prodProxy('dev', 'production'),
      prodProxy('staging', 'production'),
    ];
    for (const shape of shapes) {
      const repo = new MemoryBridgeRepo();
      const row = await repo.enqueue({
        idempotency_key: 'prod',
        kind: 'jobprep',
        payload_redacted: { text: 'clean' },
      });
      const deps = { env: shape.env, repo };
      const claimed = await claim(claimReq('w'), deps);
      const finished = await complete(
        doneReq(row.id, { ok: true, result: { token: TOKEN } }, 'w'),
        { params: Promise.resolve({ id: row.id }) },
        deps,
      );
      expect(claimed.status).toBe(404);
      expect(finished.status).toBe(404);
      expect(await textOf(claimed)).not.toContain(TOKEN);
      expect(await textOf(finished)).not.toContain(TOKEN);
      expect(shape.reads()).toBe(0);
      expect((await repo.get(row.id))?.status).toBe('queued');
      expect((await repo.get(row.id))?.attempts).toBe(0);
    }
    vi.stubEnv('APP_ENV', 'production');
    vi.stubEnv('LLM_BRIDGE_TOKEN', TOKEN);
    const viaProcess = await claim(claimReq('w'));
    expect(viaProcess.status).toBe(404);
    expect(await textOf(viaProcess)).not.toContain(TOKEN);
  });

  it('缺令牌或令牌错误返回 401，cookie 不能代替', async () => {
    const { deps } = harness();
    const cases: Array<string | null> = [null, 'wrong-token', 'bridge-token-b4-secreX'];
    for (const token of cases) {
      const claimed = await claim(claimReq('w', token), deps);
      const finished = await complete(
        doneReq('job', { ok: true, result: { leaked: TOKEN } }, 'w', token),
        { params: Promise.resolve({ id: 'job' }) },
        deps,
      );
      expect(claimed.status).toBe(401);
      expect(finished.status).toBe(401);
      const claimedText = await textOf(claimed);
      const finishedText = await textOf(finished);
      expect(claimedText).not.toContain(TOKEN);
      expect(finishedText).not.toContain(TOKEN);
      expect(claimedText).not.toContain('session-secret-b4');
      expect(finishedText).not.toContain('session-secret-b4');
      if (token) {
        expect(claimedText).not.toContain(token);
        expect(finishedText).not.toContain(token);
      }
    }
  });

  it('领取成功只返回指定字段，没有任务返回 204', async () => {
    const { repo, deps } = harness();
    const empty = await claim(claimReq('w'), deps);
    expect(empty.status).toBe(204);
    expect(await textOf(empty)).toBe('');
    const row = await repo.enqueue({
      idempotency_key: 'k',
      kind: 'jobprep',
      payload_redacted: { text: 'hello' },
    });
    const res = await claim(claimReq('w'), deps);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual([
      'attempts',
      'expires_at',
      'id',
      'kind',
      'payload_redacted',
    ]);
    expect(body).toEqual({
      id: row.id,
      kind: 'jobprep',
      attempts: 1,
      expires_at: row.expires_at,
      payload_redacted: { text: 'hello' },
    });
    expect(JSON.stringify(body)).not.toContain(TOKEN);
  });

  it('非持有者 409，超时 409，重复完成幂等', async () => {
    const held = harness();
    const row = await held.repo.enqueue({
      idempotency_key: 'hold',
      kind: 'ppt',
      payload_redacted: { text: 'clean' },
    });
    expect((await claim(claimReq('owner'), held.deps)).status).toBe(200);
    const other = await complete(
      doneReq(row.id, { ok: true, result: { text: 'nope' } }, 'other'),
      { params: Promise.resolve({ id: row.id }) },
      held.deps,
    );
    expect(other.status).toBe(409);
    expect(await textOf(other)).not.toContain('nope');
    expect((await held.repo.get(row.id))?.status).toBe('running');
    const ok = await complete(
      doneReq(row.id, { ok: true, result: { text: 'one' } }, 'owner'),
      { params: Promise.resolve({ id: row.id }) },
      held.deps,
    );
    const again = await complete(
      doneReq(row.id, { ok: true, result: { text: 'two' } }, 'owner'),
      { params: Promise.resolve({ id: row.id }) },
      held.deps,
    );
    expect(ok.status).toBe(200);
    expect(again.status).toBe(200);
    expect(await ok.json()).toEqual({ id: row.id, status: 'succeeded' });
    expect(await again.json()).toEqual({ id: row.id, status: 'succeeded' });
    expect((await held.repo.get(row.id))?.result).toEqual({ text: 'one' });

    const late = harness();
    const timed = await late.repo.enqueue({
      idempotency_key: 'late',
      kind: 'organize',
      payload_redacted: { text: 'clean' },
    });
    expect((await claim(claimReq('owner'), late.deps)).status).toBe(200);
    late.advance(BRIDGE_TOTAL_LIMIT_MS);
    const timeout = await complete(
      doneReq(timed.id, { ok: true, result: { text: 'late' } }, 'owner'),
      { params: Promise.resolve({ id: timed.id }) },
      late.deps,
    );
    expect(timeout.status).toBe(409);
    expect(await textOf(timeout)).not.toContain('late');
    expect((await late.repo.get(timed.id))?.error).toBe('timeout');
  });

  it('已取消的任务完成返回 409，不保存结果', async () => {
    const held = harness();
    const row = await held.repo.enqueue({
      idempotency_key: 'cancelled-job',
      kind: 'qa',
      payload_redacted: { text: 'clean' },
    });
    expect((await claim(claimReq('owner'), held.deps)).status).toBe(200);
    expect((await held.repo.cancel(row.id))?.status).toBe('cancelled');
    const done = await complete(
      doneReq(row.id, { ok: true, result: { text: '不应保存' } }, 'owner'),
      { params: Promise.resolve({ id: row.id }) },
      held.deps,
    );
    expect(done.status).toBe(409);
    const body = await textOf(done);
    expect(body).not.toContain('不应保存');
    const saved = await held.repo.get(row.id);
    expect(saved?.status).toBe('cancelled');
    expect(saved?.result).toBeNull();
  });

  it('完成时再拦手机号、邮箱和身份证，不写入 result', async () => {
    const { repo, deps } = harness();
    const samples = ['13800138000', 'a@b.com', '310115199506121234'];
    for (const sample of samples) {
      const row = await repo.enqueue({
        idempotency_key: sample,
        kind: 'jobprep',
        payload_redacted: { text: 'clean' },
      });
      expect((await claim(claimReq('owner'), deps)).status).toBe(200);
      const res = await complete(
        doneReq(row.id, { ok: true, result: { text: sample } }, 'owner'),
        { params: Promise.resolve({ id: row.id }) },
        deps,
      );
      expect(res.status).toBe(400);
      expect(await textOf(res)).not.toContain(sample);
      const saved = await repo.get(row.id);
      expect(saved?.status).toBe('running');
      expect(saved?.result).toBeNull();
    }
  });
});
