import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as downloadLink } from '@/app/api/v1/ppt/projects/[projectId]/download-link/route';
import {
  maxDuration,
  POST as generate,
} from '@/app/api/v1/ppt/projects/[projectId]/generate/route';
import { GET, PATCH } from '@/app/api/v1/ppt/projects/[projectId]/route';
import { POST as create } from '@/app/api/v1/ppt/projects/route';
import { resolveError, type ApiErrorBody } from '@/lib/errors';
import { shanghaiDate } from '@/server/kb/clock';
import { setDeps } from '@/server/kb/context';
import {
  acceptPptDownloadUrl,
  PptDownloadDb,
  setPptDownloadDb,
  type PptDownloadRow,
} from '@/server/ppt/download';
import { PptDb, readPptx, setPptDb } from '@/server/ppt/projects';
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
const GEN = Date.parse('2026-10-01T02:00:00.000Z');
const SECRET = 'test-secret';
const TEN_MIN = 10 * 60 * 1000;
const st = installMemDeps();
let nowMs = GEN;
let projects = new PptDb();
let downloads = new PptDownloadDb();
const prevSecret = process.env.PPT_DOWNLOAD_SIGN_SECRET;
const page = (title: string) => ({ title, points: ['甲要点', '乙要点'] });
const outline = [page('开场'), page('方法'), page('收束')];

beforeEach(() => {
  nowMs = GEN;
  bag.pending.length = 0;
  projects = new PptDb();
  downloads = new PptDownloadDb();
  setPptDb(projects);
  setPptDownloadDb(downloads);
  process.env.PPT_DOWNLOAD_SIGN_SECRET = SECRET;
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
  setPptDownloadDb(null);
  if (prevSecret === undefined) delete process.env.PPT_DOWNLOAD_SIGN_SECRET;
  else process.env.PPT_DOWNLOAD_SIGN_SECRET = prevSecret;
});

async function projectId() {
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
  const patched = await call(PATCH, 'PATCH', {
    params: { projectId: id },
    body: { outline, template_id: 'candy_purple' },
  });
  expect(patched.status).toBe(200);
  return id;
}

async function pptUsed(at = nowMs) {
  const row = (await st.repo.getQuotaUsage(UID, shanghaiDate(new Date(at)))).find(
    (item) => item.key === 'ppt_daily',
  );
  return row?.used ?? 0;
}

const postLink = (id: string) => call(downloadLink, 'POST', { params: { projectId: id } });
const flush = async () => {
  for (const task of bag.pending.splice(0)) await task();
};

function pptCopy(body: Record<string, unknown> | null) {
  return resolveError(body as ApiErrorBody, 'ppt');
}

function seed(over: Partial<PptDownloadRow> = {}): string {
  const id = crypto.randomUUID();
  const row: PptDownloadRow = {
    userId: UID,
    status: 'succeeded',
    fileKey: `${UID}/${id}.pptx`,
    filePresent: true,
    fileExpiresAt: new Date(GEN + 30 * DAY).toISOString(),
    downloadUrlExpiresAt: new Date(GEN + 7 * DAY).toISOString(),
    linkReissueDate: null,
    linkReissueCount: 0,
    ...over,
    id,
  };
  downloads.rows.set(id, row);
  return id;
}

describe('PPT generate 与 download-link', () => {
  it('AC-12-5: 选择糖果紫后生成，页数等于大纲，路由时限 180 秒', async () => {
    expect(maxDuration).toBe(180);
    const id = await projectId();
    expect((await call(generate, 'POST', { params: { projectId: id } })).status).toBe(202);
    await flush();
    expect((await call(GET, 'GET', { params: { projectId: id } })).body).toMatchObject({
      status: 'succeeded',
      step: 'generate',
      template_id: 'candy_purple',
      file_expires_at: new Date(GEN + 30 * DAY).toISOString(),
      download_url_expires_at: new Date(GEN + 7 * DAY).toISOString(),
    });
    const files = unzip(readPptx(projects, id) as Buffer);
    const slides = [...files.keys()].filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name));
    expect(slides).toHaveLength(outline.length);
    expect(await pptUsed()).toBe(1);
  });

  // DEFECT: generatePpt 只把文件写入 PptDb。download-link 只读 PptDownloadDb，
  // 生成成功后现签得到 404，发不出 10 分钟链接，窗口内也无法重签。
  it.fails(
    'AC-12-5 DEFECT: generate 之后 download-link 现签 10 分钟，窗口内重签一份新链接，ppt_daily 不增加',
    async () => {
      const id = await projectId();
      expect((await call(generate, 'POST', { params: { projectId: id } })).status).toBe(202);
      await flush();
      expect((await call(GET, 'GET', { params: { projectId: id } })).body?.status).toBe(
        'succeeded',
      );
      expect(await pptUsed()).toBe(1);
      const first = await postLink(id);
      expect(first.status).toBe(200);
      const url = String(first.body?.url);
      const exp = Date.parse(String(first.body?.expires_at));
      expect(exp).toBe(nowMs + TEN_MIN);
      expect(acceptPptDownloadUrl(url, new Date(exp - 1), SECRET)).toBe(true);
      expect(acceptPptDownloadUrl(url, new Date(exp), SECRET)).toBe(false);
      nowMs += 1000;
      const second = await postLink(id);
      expect(second.status).toBe(200);
      expect(second.body?.url).not.toBe(url);
      expect(Date.parse(String(second.body?.expires_at))).toBe(nowMs + TEN_MIN);
      expect(acceptPptDownloadUrl(String(second.body?.url), new Date(nowMs), SECRET)).toBe(true);
      expect(acceptPptDownloadUrl(url, new Date(nowMs), SECRET)).toBe(true);
      expect(await pptUsed()).toBe(1);
    },
  );

  it('AC-12-6: 超过 7 天返回 410 entry_closed（ppt.link_expired）；7 天内缺文件返回 file_deleted', async () => {
    nowMs = GEN + 7 * DAY;
    const closed = await postLink(seed());
    expect(closed.status).toBe(410);
    expect(closed.body).toMatchObject({
      code: 'GONE',
      details: { reason: 'entry_closed' },
    });
    expect(pptCopy(closed.body).key).toBe('ppt.link_expired');
    expect(closed.body?.message).toBe(pptCopy(closed.body).text);
    expect(closed.body?.url).toBeUndefined();

    nowMs = GEN + DAY;
    const missing = await postLink(seed({ fileKey: null, filePresent: false }));
    expect(missing.status).toBe(410);
    expect(missing.body).toMatchObject({
      code: 'GONE',
      details: { reason: 'file_deleted' },
    });
    expect(pptCopy(missing.body).key).toBe('ppt.file_deleted');
    expect(missing.body?.message).toBe(pptCopy(missing.body).text);
    expect(await st.repo.getQuotaUsage(UID, '2026-10-08')).toEqual([]);
    expect(await st.repo.getQuotaUsage(UID, '2026-10-02')).toEqual([]);
  });

  it('AC-12-7: 同一上海日第 11 次重签 429（ppt.link_limit），次日重置，不计 ppt_daily', async () => {
    const id = seed();
    for (let i = 0; i < 10; i += 1) expect((await postLink(id)).status).toBe(200);
    const blocked = await postLink(id);
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({
      code: 'QUOTA_EXCEEDED',
      details: { key: 'ppt_link_reissue' },
    });
    expect(pptCopy(blocked.body).key).toBe('ppt.link_limit');
    expect(blocked.body?.message).toBe(pptCopy(blocked.body).text);
    expect(downloads.rows.get(id)).toMatchObject({
      linkReissueCount: 10,
      linkReissueDate: '2026-10-01',
    });
    nowMs = Date.parse('2026-10-01T16:00:00.000Z');
    expect((await postLink(id)).status).toBe(200);
    expect(downloads.rows.get(id)).toMatchObject({
      linkReissueCount: 1,
      linkReissueDate: '2026-10-02',
    });
    expect(await st.repo.getQuotaUsage(UID, '2026-10-01')).toEqual([]);
    expect(await st.repo.getQuotaUsage(UID, '2026-10-02')).toEqual([]);
  });
});
