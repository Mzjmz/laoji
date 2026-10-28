import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { MemoryPptProjectRepo, PptDb, type PptProjectRepo } from '@/server/ppt/projects';
import { PPT_PROJECT_COLS, SupabasePptProjectRepo } from '@/server/ppt/repo-supabase';
import { fake } from '../kb/supabase-fake';

const USER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const CONV = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const pages = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ title: `第${i + 1}页`, points: ['甲', '乙'] }));

export function table(): SupabaseClient {
  const rows: Record<string, unknown>[] = [];
  let n = 0;
  const now = () => new Date(Date.UTC(2026, 9, 28, 0, 0, n++)).toISOString();
  return {
    from() {
      const filters: [string, unknown][] = [];
      let ins: Record<string, unknown> | null = null;
      let upd: Record<string, unknown> | null = null;
      let sort = false;
      const run = () => {
        if (ins) {
          const at = now();
          const row = {
            id: crypto.randomUUID(),
            step: 'scope',
            scope: null,
            outline: null,
            template_id: null,
            status: 'draft',
            stale_flags: {},
            error: null,
            file_key: null,
            file_expires_at: null,
            download_url_expires_at: null,
            created_at: at,
            updated_at: at,
            ...ins,
          };
          rows.push(row);
          return { data: row, error: null, list: [row] };
        }
        let hit = rows.filter((row) => filters.every(([key, value]) => row[key] === value));
        if (upd) for (const row of hit) Object.assign(row, upd, { updated_at: now() });
        if (sort)
          hit = [...hit].sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
        return { data: hit[0] ?? null, error: null, list: hit };
      };
      const api: Record<string, unknown> = {
        select: () => api,
        insert: (body: Record<string, unknown>) => ((ins = body), api),
        update: (body: Record<string, unknown>) => ((upd = body), api),
        eq: (key: string, value: unknown) => (filters.push([key, value]), api),
        order: () => ((sort = true), api),
        maybeSingle: () => Promise.resolve(run()),
        single: () => {
          const result = run();
          return Promise.resolve(
            result.data ? result : { data: null, error: { code: 'PGRST116' } },
          );
        },
        then: (ok: (value: unknown) => unknown) =>
          Promise.resolve(run()).then((result) => ok({ data: result.list, error: result.error })),
      };
      return api;
    },
  } as unknown as SupabaseClient;
}

function make(kind: 'memory' | 'supabase'): PptProjectRepo {
  if (kind === 'supabase') return new SupabasePptProjectRepo(table());
  let t = Date.parse('2026-10-28T00:00:00.000Z');
  return new MemoryPptProjectRepo(new PptDb(), () => new Date(t++));
}

const range = {
  code: 'VALIDATION_ERROR',
  status: 400,
  details: { field: 'outline', reason: 'pages_range' },
};

describe.each(['memory', 'supabase'] as const)('PptProjectRepo %s', (kind) => {
  it('AC-12-4 大纲 2 与 31 页为 400 VALIDATION_ERROR，3 与 30 页可写，跨用户不可见', async () => {
    const repo = make(kind);
    const deny = (outline: ReturnType<typeof pages>) =>
      expect(repo.create({ user_id: USER, conversation_id: CONV, outline })).rejects.toMatchObject(
        range,
      );
    await deny(pages(2));
    await deny(pages(31));
    expect(await repo.list(USER)).toEqual([]);
    const created = await repo.create({ user_id: USER, conversation_id: CONV });
    expect(created).toMatchObject({
      template_id: null,
      templateSelected: false,
      status: 'draft',
      outline: null,
      file_key: null,
      user_id: USER,
    });
    const outline = pages(3);
    await repo.update(USER, created.id, { outline });
    outline[0]!.title = '改输入';
    expect((await repo.get(USER, created.id))?.outline?.[0]?.title).toBe('第1页');
    expect((await repo.update(USER, created.id, { outline: pages(30) }))?.outline).toHaveLength(30);
    await expect(repo.update(USER, created.id, { outline: pages(2) })).rejects.toMatchObject(range);
    await expect(repo.update(USER, created.id, { outline: pages(31) })).rejects.toMatchObject(
      range,
    );
    expect(await repo.get(OTHER, created.id)).toBeNull();
    expect(
      await repo.update(OTHER, created.id, { error: 'ppt.failed', outline: pages(3) }),
    ).toBeNull();
    expect((await repo.get(USER, created.id))?.outline).toHaveLength(30);
    expect((await repo.get(USER, created.id))?.error).toBeNull();
    expect(await repo.update(USER, created.id, { template_id: 'candy_purple' })).toMatchObject({
      templateSelected: true,
    });
    expect(await repo.update(USER, created.id, { template_id: null })).toMatchObject({
      templateSelected: false,
    });
    const key = `${USER}/${created.id}.pptx`;
    const filed = await repo.update(USER, created.id, {
      file_key: key,
      file_expires_at: '2026-11-27T00:00:00.000Z',
      download_url_expires_at: '2026-11-04T00:00:00.000Z',
      status: 'succeeded',
      stale_flags: { generate: true },
      error: 'ppt.failed',
    });
    expect(filed).toMatchObject({
      file_key: key,
      file_expires_at: '2026-11-27T00:00:00.000Z',
      status: 'succeeded',
      stale_flags: { generate: true },
      error: 'ppt.failed',
    });
    expect(JSON.stringify(filed)).not.toContain('"bytes"');
    const second = await repo.create({ user_id: USER, conversation_id: CONV });
    await repo.update(USER, created.id, { status: 'failed' });
    expect((await repo.list(USER)).map((row) => row.id)).toEqual([created.id, second.id]);
    expect(await repo.list(OTHER)).toEqual([]);
    if (repo instanceof MemoryPptProjectRepo) {
      expect(repo.db.projects.get(created.id)?.file?.bytes).toBeUndefined();
      expect(repo.db.projects.get(created.id)?.fileKey).toBe(key);
    }
  });
});

describe('SupabasePptProjectRepo 列与错误', () => {
  it('AC-12-4 只写 0002 列和 file_key，23514 映射为 400 且不带库原文', async () => {
    const denied = fake({ ppt_project: { data: null } });
    await expect(
      new SupabasePptProjectRepo(denied.client).create({
        user_id: USER,
        conversation_id: CONV,
        outline: pages(2),
      }),
    ).rejects.toMatchObject(range);
    expect(denied.log.some((line) => line.startsWith('ppt_project.insert'))).toBe(false);
    const ok = fake({
      ppt_project: {
        data: {
          id: PID,
          user_id: USER,
          conversation_id: CONV,
          step: 'scope',
          template_id: 'candy_purple',
          status: 'draft',
          stale_flags: {},
          created_at: 't',
          updated_at: 't',
        },
      },
    });
    const db = new SupabasePptProjectRepo(ok.client);
    expect(
      await db.create({ user_id: USER, conversation_id: CONV, file_key: `${USER}/a.pptx` }),
    ).toMatchObject({ templateSelected: true });
    const insertLine = ok.log.find((line) => line.startsWith('ppt_project.insert(')) ?? '';
    const inserted = (
      JSON.parse(insertLine.slice('ppt_project.insert('.length, -1)) as unknown[]
    )[0] as Record<string, unknown>;
    expect(inserted.user_id).toBe(USER);
    expect(inserted).not.toHaveProperty('bytes');
    expect(inserted).not.toHaveProperty('templateSelected');
    expect(Object.keys(inserted).every((name) => PPT_PROJECT_COLS.split(',').includes(name))).toBe(
      true,
    );
    expect(ok.log.some((line) => line.includes(PPT_PROJECT_COLS))).toBe(true);
    const hidden = fake({ ppt_project: { data: null } });
    expect(await new SupabasePptProjectRepo(hidden.client).get(OTHER, PID)).toBeNull();
    expect(hidden.log.join('\n')).toContain(OTHER);
    const secret = 'outline check secret';
    const check = fake({
      ppt_project: { data: null, error: { code: '23514', message: secret } as { code: string } },
    });
    await expect(
      new SupabasePptProjectRepo(check.client).update(USER, PID, { outline: pages(3) }),
    ).rejects.toThrow(/^页数需在 3–30 之间$/);
    const broken = fake({
      ppt_project: {
        data: null,
        error: { code: '42501', message: 'permission denied' } as { code: string },
      },
    });
    await expect(new SupabasePptProjectRepo(broken.client).list(USER)).rejects.toThrow(
      /^db error 42501$/,
    );
  });
});
