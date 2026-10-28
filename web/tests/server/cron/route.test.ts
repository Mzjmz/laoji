// POST /api/internal/cron：CRON_SECRET 常量时间比对。未配置 503，缺失或错误 401，都不跑任务。
// delete_originals / cleanup_parse_failed → runResumeDailyCleanup（AC-09-31 / F05，删除再失败走 L11）。
// reembed → selectForDailyReembed + writeEntryEmbedding（AC-G-12）。不看 TEST_HOOKS。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/internal/cron/route';
import { setDeps } from '@/server/kb/context';
import { MockEmbedder } from '@/server/kb/embed';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { createEntry } from '@/server/kb/services/entries';
import { createCategory, createSpace } from '@/server/kb/services/spaces';
import type { UploadFileRow } from '@/server/resume/ports';
import { setResumeDeps } from '@/server/resume';
import { makeLogger } from '@/server/resume/safe-log';
import type { PipelineDeps } from '@/server/resume/upload-pipeline';
import { writeEntryEmbedding } from '@/server/kb/embed';
import { memCtx, UID } from '../kb/helpers';
import { makeFakes } from '../resume/fakes';

const SECRET = 'cron-secret-test';
const HOUR = 60 * 60 * 1000;
type Fakes = ReturnType<typeof makeFakes>;

const saved = {
  CRON_SECRET: process.env.CRON_SECRET,
  TEST_HOOKS_ENABLED: process.env.TEST_HOOKS_ENABLED,
  TEST_HOOKS_SECRET: process.env.TEST_HOOKS_SECRET,
};

function restoreEnv() {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function wire(f: Fakes) {
  const deps: PipelineDeps = {
    repo: f.repo,
    storage: f.storage,
    parser: f.parser,
    log: makeLogger(f.sink),
    newKey: (userId) => `${userId}/x`,
  };
  setResumeDeps(deps);
  return f;
}

async function seed(f: Fakes, key: string, ageMs: number, over: Partial<UploadFileRow> = {}) {
  const row = await f.repo.insertUploadFile({
    user_id: 'u1',
    purpose: 'resume',
    filename: `${key}.md`,
    mime: 'text/markdown',
    size: 1,
    storage_key: key,
    parse_status: 'done',
    extracted_text: null,
    extracted_text_len: null,
    resume_text_redacted: '已脱敏',
    redact_status: 'ok',
    redacted_count: 1,
    parse_fail_reason: null,
    redact_fail_reason: null,
    file_deleted_at: null,
    resume_deleted_at: null,
    delete_attempts: 0,
    ...over,
  });
  await f.repo.updateUploadFile('u1', row.id, {
    created_at: new Date(Date.now() - ageMs).toISOString(),
  });
  f.objects.set(key, new Uint8Array([1]));
  return f.rows.get(row.id)!;
}

function post(job: string | null, secret?: string | null) {
  const url =
    job == null
      ? 'http://localhost/api/internal/cron'
      : `http://localhost/api/internal/cron?job=${job}`;
  const headers = new Headers();
  if (secret) headers.set('authorization', `Bearer ${secret}`);
  return POST(new Request(url, { method: 'POST', headers }));
}

describe('POST /api/internal/cron', () => {
  let f: Fakes;
  let embedder: MockEmbedder;
  let repo: MemoryRepo;
  let catId: string;

  beforeEach(async () => {
    process.env.CRON_SECRET = SECRET;
    delete process.env.TEST_HOOKS_ENABLED;
    delete process.env.TEST_HOOKS_SECRET;
    f = wire(makeFakes());
    await seed(f, 'u1/old', 25 * HOUR);
    repo = new MemoryRepo();
    embedder = new MockEmbedder({ fail: true });
    const ctx = memCtx(repo, UID, embedder);
    setDeps({
      repo,
      clock: ctx.clock,
      tokens: { verify: async () => UID },
      rateLimit: ctx.rateLimit,
      embedder,
      llm: ctx.llm,
    });
    const sp = await createSpace(ctx, { name: 'S' });
    const cat = await createCategory(ctx, sp.id, { name: 'C' });
    catId = cat.id;
    await createEntry(ctx, { title: '待补', category_id: cat.id, content_md: '正文' });
  });

  afterEach(() => {
    setResumeDeps(null);
    setDeps(null);
    restoreEnv();
  });

  function unchanged() {
    const old = [...f.rows.values()].find((row) => row.storage_key === 'u1/old');
    return {
      deleted: old?.file_deleted_at ?? null,
      attempts: old?.delete_attempts,
      calls: embedder.calls,
    };
  }

  it('CRON_SECRET 未配置返回 503，不跑清扫也不补向量', async () => {
    const before = unchanged();
    delete process.env.CRON_SECRET;
    const res = await post('delete_originals', SECRET);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ code: 'UNAVAILABLE', message: 'cron unavailable' });
    expect(unchanged()).toEqual(before);
  });

  it('缺少 Authorization 返回 401，不跑任务', async () => {
    const before = unchanged();
    const res = await post('delete_originals');
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ code: 'UNAUTHORIZED', message: 'unauthorized' });
    expect(unchanged()).toEqual(before);
  });

  it('Bearer 不匹配返回 401，响应和日志都不含密钥', async () => {
    const before = unchanged();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await post('reembed', 'cron-secret-tes');
    expect(res.status).toBe(401);
    expect(await res.text()).not.toContain(SECRET);
    expect(JSON.stringify(spy.mock.calls)).not.toContain(SECRET);
    expect(unchanged()).toEqual(before);
    spy.mockRestore();
  });

  it('AC-09-31 F05 delete_originals 只删满 24h 的脱敏成功原文件', async () => {
    const young = await seed(f, 'u1/young', HOUR);
    const res = await post('delete_originals', SECRET);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ job: 'delete_originals', swept: 1 });
    const old = [...f.rows.values()].find((row) => row.storage_key === 'u1/old');
    expect(old?.file_deleted_at).toEqual(expect.any(String));
    expect(f.objects.has('u1/old')).toBe(false);
    expect(f.rows.get(young.id)?.file_deleted_at).toBeNull();
    expect(f.objects.has('u1/young')).toBe(true);
  });

  it('L11 删除再失败只累加 delete_attempts，swept 为 0', async () => {
    f.storage.remove = async () => {
      throw new Error('storage down');
    };
    const res = await post('delete_originals', SECRET);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ job: 'delete_originals', swept: 0 });
    const old = [...f.rows.values()].find((row) => row.storage_key === 'u1/old');
    expect(old?.file_deleted_at).toBeNull();
    expect(old?.delete_attempts).toBe(1);
    expect(f.logs.some((line) => line.includes('resume_file_delete_failed'))).toBe(true);
    expect(f.logs.join('\n')).not.toContain('已脱敏');
  });

  it('cleanup_parse_failed 清掉满 24h 的解析失败原文件，第二次 swept 为 0', async () => {
    await seed(f, 'u1/bad', 25 * HOUR, {
      parse_status: 'failed',
      redact_status: null,
      resume_text_redacted: null,
      parse_fail_reason: 'corrupt',
      redacted_count: 0,
    });
    const first = await post('cleanup_parse_failed', SECRET);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ job: 'cleanup_parse_failed', swept: 2 });
    const second = await post('cleanup_parse_failed', SECRET);
    expect(await second.json()).toEqual({ job: 'cleanup_parse_failed', swept: 0 });
  });

  it('未知 job 返回 400，不跑任务', async () => {
    const before = unchanged();
    const res = await post('file_expiry', SECRET);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ code: 'VALIDATION_ERROR', message: 'unknown job' });
    expect(unchanged()).toEqual(before);
    const missing = await post(null, SECRET);
    expect(missing.status).toBe(400);
  });

  it('AC-G-12 reembed 只补 pending 和 failed，跳过 done 与已删除', async () => {
    const ctx = memCtx(repo, UID, embedder);
    embedder.fail = false;
    const done = await createEntry(ctx, { title: '完成', category_id: catId, content_md: 'a' });
    expect(done.embedding_status).toBe('done');
    embedder.fail = true;
    const created = await createEntry(ctx, { title: '失败', category_id: catId, content_md: 'b' });
    let failed = await repo.getEntry(ctx.userId, created.id);
    if (!failed) throw new Error('missing entry');
    failed = await writeEntryEmbedding(ctx, failed);
    failed = await writeEntryEmbedding(ctx, failed);
    expect(failed.embedding_status).toBe('failed');
    const gone = await createEntry(ctx, { title: '删除', category_id: catId });
    expect(await repo.softDeleteEntry(ctx.userId, gone.id)).toBe(true);
    const calls = embedder.calls;
    embedder.fail = false;
    const res = await post('reembed', SECRET);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ job: 'reembed', swept: 2 });
    expect(embedder.calls).toBe(calls + 2);
    expect((await repo.getEntry(ctx.userId, done.id))?.embedding_status).toBe('done');
    expect((await repo.getEntry(ctx.userId, failed.id))?.embedding_status).toBe('done');
    const pending = repo.entries.find((row) => row.title === '待补');
    expect(pending?.embedding_status).toBe('done');
  });

  it('TEST_HOOKS 关闭或密钥不对也不影响 cron', async () => {
    process.env.TEST_HOOKS_ENABLED = 'false';
    process.env.TEST_HOOKS_SECRET = 'not-the-cron-secret';
    const off = await post('delete_originals', SECRET);
    expect(off.status).toBe(200);
    expect(await off.json()).toMatchObject({ job: 'delete_originals' });
    process.env.TEST_HOOKS_ENABLED = 'true';
    const on = await post('reembed', SECRET);
    expect(on.status).toBe(200);
    expect(await on.json()).toMatchObject({ job: 'reembed', swept: 1 });
  });

  it('任务抛错返回 500，日志不含密钥和请求头', async () => {
    f.repo.findStalePending = async () => {
      throw new Error(`boom ${SECRET} Bearer`);
    };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await post('delete_originals', SECRET);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ code: 'INTERNAL_ERROR', message: 'cron failed' });
    const logged = JSON.stringify(spy.mock.calls);
    expect(logged).not.toContain(SECRET);
    expect(logged).not.toContain('authorization');
    expect(logged).toContain('cron_failed');
    spy.mockRestore();
  });
});
