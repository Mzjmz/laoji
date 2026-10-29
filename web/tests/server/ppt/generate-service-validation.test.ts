/** generatePptFromRepo 的 Supabase 校验分支。PPT_REPO=supabase。失败不预扣 ppt_daily，也不改行状态。 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generatePptFromRepo } from '@/server/ppt/generate-service';
import type { PptOutlinePage, PptSchedule } from '@/server/ppt/projects';
import { SupabasePptProjectRepo } from '@/server/ppt/repo-supabase';
import { err, memCtx, UID } from '../kb/helpers';
import { installMemDeps } from '../kb/route-helpers';
import { fakePptTable } from './fake-project-table';

const DATE = '2026-10-28';
const page = (title: string): PptOutlinePage => ({ title, points: ['甲要点', '乙要点'] });
const pages = (count: number) => Array.from({ length: count }, (_, i) => page(`第${i + 1}页`));
const st = installMemDeps();
const pending: Array<() => Promise<void>> = [];
const schedule: PptSchedule = (task) => {
  pending.push(task);
};

beforeEach(() => {
  pending.length = 0;
  vi.stubEnv('PPT_REPO', 'supabase');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function usage() {
  const row = (await st.repo.getQuotaUsage(UID, DATE)).find((item) => item.key === 'ppt_daily');
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}

async function boot(outline: PptOutlinePage[] | null = pages(3)) {
  const db = fakePptTable();
  const repo = new SupabasePptProjectRepo(db.client);
  const created = await repo.create({
    user_id: UID,
    conversation_id: crypto.randomUUID(),
    outline,
    template_id: 'candy_purple',
    status: 'draft',
    step: 'template',
    stale_flags: { generate: true },
  });
  return { db, repo, id: created.id, ctx: memCtx(st.repo) };
}

function rawOf(db: ReturnType<typeof fakePptTable>, id: string) {
  const raw = db.rows.find((item) => item.id === id);
  if (!raw) throw new Error('row missing in fake table');
  return raw;
}

/** 更新链上的 id 对不上任何行，select 返回空。行本身不写。 */
function dropUpdate(client: SupabaseClient): SupabaseClient {
  const from = client.from.bind(client);
  return {
    from(table: string) {
      const api = from(table) as unknown as {
        update: (body: Record<string, unknown>) => unknown;
        eq: (key: string, value: unknown) => unknown;
      };
      let updating = false;
      const update = api.update.bind(api);
      const eq = api.eq.bind(api);
      api.update = (body) => {
        updating = true;
        return update(body);
      };
      api.eq = (key, value) => eq(key, updating && key === 'id' ? crypto.randomUUID() : value);
      return api;
    },
  } as unknown as SupabaseClient;
}

async function expectFailure(
  db: ReturnType<typeof fakePptTable>,
  id: string,
  run: () => Promise<unknown>,
  details: { field: string; reason: string },
) {
  const before = structuredClone(rawOf(db, id));
  const quota = await usage();
  const reserve = vi.spyOn(st.repo, 'reserveQuota');
  const settle = vi.spyOn(st.repo, 'settleQuota');
  const release = vi.spyOn(st.repo, 'releaseQuota');
  try {
    expect(process.env.PPT_REPO).toBe('supabase');
    expect(await err(run())).toMatchObject({ code: 'VALIDATION_ERROR', status: 400, details });
    expect(pending).toHaveLength(0);
    expect(reserve).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
    expect(await usage()).toEqual(quota);
    expect(rawOf(db, id)).toEqual(before);
  } finally {
    reserve.mockRestore();
    settle.mockRestore();
    release.mockRestore();
  }
}

describe('PPT 生成服务校验', () => {
  it('行不存在返回 404，不预扣 ppt_daily，别的行不变', async () => {
    const { db, repo, id, ctx } = await boot();
    const missing = crypto.randomUUID();
    const before = structuredClone(db.rows);
    const reserve = vi.spyOn(st.repo, 'reserveQuota');
    expect(process.env.PPT_REPO).toBe('supabase');
    expect(await err(generatePptFromRepo(ctx, repo, missing, schedule))).toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    });
    expect(missing).not.toBe(id);
    expect(pending).toHaveLength(0);
    expect(reserve).not.toHaveBeenCalled();
    expect(await usage()).toEqual({ used: 0, reserved: 0 });
    expect(db.rows).toEqual(before);
  });

  it('标记写回落空返回 404，不预扣也不改行状态', async () => {
    const { db, id, ctx } = await boot();
    const repo = new SupabasePptProjectRepo(dropUpdate(db.client));
    const before = structuredClone(rawOf(db, id));
    const reserve = vi.spyOn(st.repo, 'reserveQuota');
    expect(await err(generatePptFromRepo(ctx, repo, id, schedule))).toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    });
    expect(pending).toHaveLength(0);
    expect(reserve).not.toHaveBeenCalled();
    expect(await usage()).toEqual({ used: 0, reserved: 0 });
    expect(rawOf(db, id)).toEqual(before);
    expect(before.status).toBe('draft');
  });

  it('无大纲为 outline required，不预扣也不改状态', async () => {
    const { db, repo, id, ctx } = await boot();
    rawOf(db, id).outline = null;
    await expectFailure(db, id, () => generatePptFromRepo(ctx, repo, id, schedule), {
      field: 'outline',
      reason: 'required',
    });
  });

  it('未选模板为 template_id required，不预扣也不改状态', async () => {
    const { db, repo, id, ctx } = await boot();
    rawOf(db, id).template_id = null;
    await expectFailure(db, id, () => generatePptFromRepo(ctx, repo, id, schedule), {
      field: 'template_id',
      reason: 'required',
    });
  });

  it('大纲或模板过期为 stale_flags needs_confirm，不预扣也不改状态', async () => {
    for (const flags of [{ outline: true }, { template: true }] as const) {
      pending.length = 0;
      const { db, repo, id, ctx } = await boot();
      rawOf(db, id).stale_flags = { ...flags };
      await expectFailure(db, id, () => generatePptFromRepo(ctx, repo, id, schedule), {
        field: 'stale_flags',
        reason: 'needs_confirm',
      });
    }
  });

  it('未知模板为 template_id unknown，不预扣也不改状态', async () => {
    const { db, repo, id, ctx } = await boot();
    rawOf(db, id).template_id = 'missing';
    await expectFailure(db, id, () => generatePptFromRepo(ctx, repo, id, schedule), {
      field: 'template_id',
      reason: 'unknown',
    });
  });

  it('页数 2 与 31 为 pages_range，不预扣也不改状态', async () => {
    for (const count of [2, 31]) {
      pending.length = 0;
      const { db, repo, id, ctx } = await boot();
      rawOf(db, id).outline = pages(count);
      await expectFailure(db, id, () => generatePptFromRepo(ctx, repo, id, schedule), {
        field: 'outline',
        reason: 'pages_range',
      });
    }
  });

  it('页数 3 与 30 通过校验，预扣 ppt_daily 并把状态写成 generating', async () => {
    for (const count of [3, 30]) {
      pending.length = 0;
      const { repo, id, ctx } = await boot(pages(count));
      const reserve = vi.spyOn(st.repo, 'reserveQuota');
      try {
        const started = await generatePptFromRepo(ctx, repo, id, schedule);
        expect(started).toMatchObject({ status: 'generating', error: null });
        expect(started.outline).toHaveLength(count);
        expect(pending).toHaveLength(1);
        expect(reserve).toHaveBeenCalledTimes(1);
        expect(await repo.get(UID, id)).toMatchObject({
          status: 'generating',
          error: null,
          template_id: 'candy_purple',
          stale_flags: { generate: true },
        });
        expect((await repo.get(UID, id))?.outline).toHaveLength(count);
      } finally {
        reserve.mockRestore();
      }
    }
    expect(await usage()).toEqual({ used: 0, reserved: 2 });
  });
});
