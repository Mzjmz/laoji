import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { GET, PATCH } from '@/app/api/v1/ppt/projects/[projectId]/route';
import { POST as generate } from '@/app/api/v1/ppt/projects/[projectId]/generate/route';
import { POST as create } from '@/app/api/v1/ppt/projects/route';
import { setDeps } from '@/server/kb/context';
import { PptDb, readPptx, setPptDb } from '@/server/ppt/projects';
import {
  getPptStorage,
  PPT_BUCKET,
  PPTX_MIME,
  pptObjectKey,
  setPptStorage,
  supabasePptStorage,
  type PptStorage,
} from '@/server/ppt/storage';
import { unzip } from '../export/unzip';
import { UID } from '../kb/helpers';
import { call, installMemDeps, TOKEN } from '../kb/route-helpers';

const bag = vi.hoisted(() => ({ pending: [] as Array<() => Promise<void>> }));
vi.mock('next/server', () => ({
  after: (task: () => Promise<void> | void) => {
    bag.pending.push(async () => {
      await task();
    });
  },
}));

const DAY = 86_400_000;
const GEN = Date.parse('2026-10-28T02:00:00.000Z');
const DATE = '2026-10-28';
const EVENT_KEYS = ['duration_ms', 'page_count', 'success', 'template_id'];
const st = installMemDeps();
let nowMs = GEN;
let db = new PptDb();

beforeEach(() => {
  nowMs = GEN;
  bag.pending.length = 0;
  db = new PptDb();
  setPptDb(db);
  setPptStorage(null);
  setDeps({
    repo: st.repo,
    clock: { now: () => new Date(nowMs) },
    tokens: { verify: async (t) => (t === TOKEN ? UID : null) },
    rateLimit: async () => ({ ok: true, retryAfterSec: 0 }),
    embedder: st.embedder,
    llm: st.llm,
  });
});
afterEach(() => {
  setPptDb(null);
  setPptStorage(null);
  vi.unstubAllEnvs();
});

const page = (title: string) => ({ title, points: ['甲要点', '乙要点'] });
const flush = async () => {
  for (const task of bag.pending.splice(0)) await task();
};

async function pptUsage() {
  const row = (await st.repo.getQuotaUsage(UID, DATE)).find((item) => item.key === 'ppt_daily');
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}

async function ready(titles: string[], templateId: string) {
  const conv = await st.repo.insertConversation({
    user_id: UID,
    type: 'reading',
    title: null,
    use_kb: false,
    space_scope: { mode: 'all' },
    book_title: '虚构书稿',
    book_author: null,
  });
  const created = await call(create, 'POST', { body: { conversation_id: conv.id } });
  expect(created.status).toBe(201);
  const id = String(created.body?.id);
  const outline = titles.map(page);
  expect(
    (
      await call(PATCH, 'PATCH', {
        params: { projectId: id },
        body: { outline, template_id: templateId },
      })
    ).status,
  ).toBe(200);
  return { id, outline };
}

function pptGenerateEvents() {
  return st.repo.events.filter((event) => event.name === 'ppt_generate');
}

function expectWhitelist(
  props: Record<string, unknown>,
  expected: { page_count: number; template_id: string; success: boolean; duration_ms: number },
) {
  expect(Object.keys(props).sort()).toEqual(EVENT_KEYS);
  expect(props).toEqual(expected);
}

interface UploadCall {
  bucket: string;
  key: string;
  body: Uint8Array;
  contentType?: string;
  upsert?: boolean;
}

function fakeClient(error?: string): { db: SupabaseClient; calls: UploadCall[] } {
  const calls: UploadCall[] = [];
  const db = {
    storage: {
      from(bucket: string) {
        return {
          async upload(
            key: string,
            body: Uint8Array,
            options?: { contentType?: string; upsert?: boolean },
          ) {
            calls.push({
              bucket,
              key,
              body,
              contentType: options?.contentType,
              upsert: options?.upsert,
            });
            if (error) return { data: null, error: { message: error } };
            return { data: { path: key }, error: null };
          },
        };
      },
    },
  };
  return { db: db as unknown as SupabaseClient, calls };
}

describe('ppt storage 适配器', () => {
  it('写入桶 ppt，键为 user_id/project_id.pptx，失败不带驱动原文', async () => {
    const key = pptObjectKey(UID, 'proj-1');
    expect(key).toBe(`${UID}/proj-1.pptx`);
    expect(PPT_BUCKET).toBe('ppt');
    const bytes = new Uint8Array([1, 2, 3]);
    const ok = fakeClient();
    await supabasePptStorage(ok.db).put(key, bytes, PPTX_MIME);
    expect(ok.calls).toEqual([
      { bucket: 'ppt', key, body: bytes, contentType: PPTX_MIME, upsert: true },
    ]);

    const leaked = 'https://proj.supabase.co/storage/v1/object?token=secret';
    const bad = fakeClient(leaked);
    await expect(supabasePptStorage(bad.db).put(key, bytes, PPTX_MIME)).rejects.toThrow(
      /^storage put failed$/,
    );
  });

  it('注入优先；非生产无密钥返回 null；生产无密钥抛出缺项名', () => {
    const fake: PptStorage = { put: async () => {} };
    setPptStorage(fake);
    expect(getPptStorage({ APP_ENV: 'production' })).toBe(fake);
    setPptStorage(null);
    expect(getPptStorage({ APP_ENV: 'dev' })).toBeNull();
    expect(
      getPptStorage({ APP_ENV: 'staging', SUPABASE_URL: 'http://127.0.0.1:54321' }),
    ).toBeNull();
    expect(() => getPptStorage({ APP_ENV: 'production' })).toThrow(
      'supabase env missing: SUPABASE_URL',
    );
    expect(() => getPptStorage({ APP_ENV: 'dev', VERCEL_ENV: 'production' })).toThrow(
      'supabase env missing: SUPABASE_URL',
    );
    expect(() =>
      getPptStorage({ APP_ENV: 'production', SUPABASE_URL: 'http://127.0.0.1:54321' }),
    ).toThrow('supabase env missing: SUPABASE_SERVICE_ROLE_KEY');
    const live = getPptStorage({
      APP_ENV: 'production',
      SUPABASE_URL: 'http://127.0.0.1:54321',
      SUPABASE_SERVICE_ROLE_KEY: 'svc',
    });
    expect(live?.put).toEqual(expect.any(Function));
  });
});

describe('generatePpt 上传与 ppt_generate', () => {
  it('上传成功后才结算，埋点 props 恰为白名单', async () => {
    const titles = ['开场', '方法', '证据', '收束'];
    const { id, outline } = await ready(titles, 'candy_purple');
    const calls: { key: string; body: Uint8Array; mime: string }[] = [];
    const storage: PptStorage = {
      async put(key, body, mime) {
        expect(await pptUsage()).toEqual({ used: 0, reserved: 1 });
        nowMs += 25;
        calls.push({ key, body, mime });
      },
    };
    setPptStorage(storage);
    expect((await call(generate, 'POST', { params: { projectId: id } })).status).toBe(202);
    expect(await pptUsage()).toEqual({ used: 0, reserved: 1 });
    await flush();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ key: `${UID}/${id}.pptx`, mime: PPTX_MIME });
    const slides = [...unzip(Buffer.from(calls[0]!.body)).keys()].filter((name) =>
      /^ppt\/slides\/slide\d+\.xml$/.test(name),
    );
    expect(slides).toHaveLength(outline.length);
    expect(readPptx(db, id)).toBeNull();
    expect(await pptUsage()).toEqual({ used: 1, reserved: 0 });
    const view = await call(GET, 'GET', { params: { projectId: id } });
    expect(view.body).toMatchObject({
      status: 'succeeded',
      step: 'generate',
      outline,
      file_expires_at: new Date(GEN + 30 * DAY).toISOString(),
      download_url_expires_at: new Date(GEN + 7 * DAY).toISOString(),
    });
    expect(pptGenerateEvents()).toHaveLength(1);
    expectWhitelist(pptGenerateEvents()[0]!.props, {
      page_count: outline.length,
      template_id: 'candy_purple',
      success: true,
      duration_ms: 25,
    });
  });

  it('上传失败退回次数并保留大纲，埋点 props 恰为白名单', async () => {
    const titles = ['开场', '方法', '收束'];
    const { id, outline } = await ready(titles, 'clear_blue');
    const storage: PptStorage = {
      async put() {
        expect(await pptUsage()).toEqual({ used: 0, reserved: 1 });
        nowMs += 10;
        throw new Error('storage put failed');
      },
    };
    setPptStorage(storage);
    expect((await call(generate, 'POST', { params: { projectId: id } })).status).toBe(202);
    await flush();
    expect(await pptUsage()).toEqual({ used: 0, reserved: 0 });
    expect(readPptx(db, id)).toBeNull();
    const view = await call(GET, 'GET', { params: { projectId: id } });
    expect(view.body).toMatchObject({
      status: 'failed',
      error: 'ppt.failed',
      outline,
      file_expires_at: null,
    });
    expect(pptGenerateEvents()).toHaveLength(1);
    expectWhitelist(pptGenerateEvents()[0]!.props, {
      page_count: 3,
      template_id: 'clear_blue',
      success: false,
      duration_ms: 10,
    });
  });

  it('非生产且没有密钥时字节留在内存，readPptx 仍能读到', async () => {
    const { id, outline } = await ready(['甲', '乙', '丙'], 'ink_wash');
    expect(getPptStorage()).toBeNull();
    expect((await call(generate, 'POST', { params: { projectId: id } })).status).toBe(202);
    await flush();
    const files = unzip(readPptx(db, id) as Buffer);
    const slides = [...files.keys()].filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name));
    expect(slides).toHaveLength(outline.length);
    expect(await pptUsage()).toEqual({ used: 1, reserved: 0 });
    expectWhitelist(pptGenerateEvents()[0]!.props, {
      page_count: 3,
      template_id: 'ink_wash',
      success: true,
      duration_ms: 0,
    });
  });

  it('生产没有密钥时失败退回，字节不留在内存', async () => {
    vi.stubEnv('APP_ENV', 'production');
    vi.stubEnv('SUPABASE_URL', '');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    const { id, outline } = await ready(['甲', '乙', '丙'], 'candy_purple');
    expect((await call(generate, 'POST', { params: { projectId: id } })).status).toBe(202);
    await flush();
    expect(readPptx(db, id)).toBeNull();
    expect(await pptUsage()).toEqual({ used: 0, reserved: 0 });
    const view = await call(GET, 'GET', { params: { projectId: id } });
    expect(view.body).toMatchObject({ status: 'failed', error: 'ppt.failed', outline });
    expectWhitelist(pptGenerateEvents()[0]!.props, {
      page_count: 3,
      template_id: 'candy_purple',
      success: false,
      duration_ms: 0,
    });
  });
});
