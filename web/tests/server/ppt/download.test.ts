import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POST } from '@/app/api/v1/ppt/projects/[projectId]/download-link/route';
import { GET as templates } from '@/app/api/v1/ppt/templates/route';
import { setDeps } from '@/server/kb/context';
import { shanghaiDate } from '@/server/kb/clock';
import {
  acceptPptDownloadUrl,
  PptDownloadDb,
  setPptDownloadDb,
  type PptDownloadRow,
} from '@/server/ppt/download';
import { OTHER, UID } from '../kb/helpers';
import { call, installMemDeps, TOKEN } from '../kb/route-helpers';

const DAY = 86_400_000;
const GEN = Date.parse('2026-10-01T02:00:00.000Z');
const SECRET = 'test-secret';
const LIMIT = '今天这个文件的下载次数已用完（每天 10 次），明天再来下载吧，不扣生成次数。';
const st = installMemDeps();
let nowMs = GEN;
let db = new PptDownloadDb();
const prevSecret = process.env.PPT_DOWNLOAD_SIGN_SECRET;

beforeEach(() => {
  nowMs = GEN;
  db = new PptDownloadDb();
  setPptDownloadDb(db);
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
  setPptDownloadDb(null);
  if (prevSecret === undefined) delete process.env.PPT_DOWNLOAD_SIGN_SECRET;
  else process.env.PPT_DOWNLOAD_SIGN_SECRET = prevSecret;
});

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
  db.rows.set(id, row);
  return id;
}
const post = (id: string, token?: string | null) =>
  call(POST, 'POST', { params: { projectId: id }, token });
const results = () =>
  st.repo.events.filter((e) => e.name === 'ppt_download_link').map((e) => e.props.result);

describe('PPT 下载链接', () => {
  it('AC-12-11 三套模板，糖果紫在先', async () => {
    const res = await call(templates, 'GET');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      { id: 'candy_purple', name: '糖果紫', thumbnail_url: '/ppt/thumbnails/candy_purple.svg' },
      { id: 'ink_wash', name: '水墨雅致', thumbnail_url: '/ppt/thumbnails/ink_wash.svg' },
      { id: 'clear_blue', name: '清爽蓝', thumbnail_url: '/ppt/thumbnails/clear_blue.svg' },
    ]);
    expect((await call(templates, 'GET', { token: null })).status).toBe(401);
  });

  it('AC-12-9 现签 10 分钟，过期拒绝后再签，不计 ppt_daily', async () => {
    const id = seed();
    const first = await post(id);
    expect(first.status).toBe(200);
    const url = String(first.body?.url);
    const exp = Date.parse(String(first.body?.expires_at));
    expect(exp).toBe(nowMs + 10 * 60 * 1000);
    expect(acceptPptDownloadUrl(url, new Date(exp - 1), SECRET)).toBe(true);
    expect(acceptPptDownloadUrl(url, new Date(exp), SECRET)).toBe(false);
    expect(acceptPptDownloadUrl(`${url}x`, new Date(nowMs), SECRET)).toBe(false);
    nowMs = exp;
    const second = await post(id);
    expect(second.status).toBe(200);
    expect(second.body?.url).not.toBe(url);
    expect(acceptPptDownloadUrl(String(second.body?.url), new Date(nowMs), SECRET)).toBe(true);
    expect(db.rows.get(id)?.linkReissueCount).toBe(2);
    expect(await st.repo.getQuotaUsage(UID, shanghaiDate(new Date(nowMs)))).toEqual([]);
    expect(results()).toEqual(['ok', 'ok']);
  });

  it('AC-12-12 第 7 天末仍可签，第 8 天与第 31 天 entry_closed', async () => {
    nowMs = GEN + 7 * DAY - 1;
    expect((await post(seed())).status).toBe(200);
    nowMs = GEN + 7 * DAY;
    const day8 = await post(seed());
    expect(day8.status).toBe(410);
    expect(day8.body).toMatchObject({
      code: 'GONE',
      message: '下载入口已关闭（生成超过 7 天），请重新生成',
      details: { reason: 'entry_closed' },
    });
    expect(day8.body?.url).toBeUndefined();
    nowMs = GEN + 30 * DAY;
    const day31 = await post(seed({ fileKey: null, filePresent: false }));
    expect(day31.body).toMatchObject({ code: 'GONE', details: { reason: 'entry_closed' } });
    const kept = await post(seed());
    expect(kept.body).toMatchObject({ details: { reason: 'entry_closed' } });
    nowMs = GEN + DAY;
    const clamped = await post(seed({ fileExpiresAt: new Date(GEN + DAY).toISOString() }));
    expect(clamped.body).toMatchObject({ details: { reason: 'entry_closed' } });
    expect(results().filter((item) => item === 'expired')).toHaveLength(4);
  });

  it('AC-12-12 入口期内文件缺失才返回 file_deleted', async () => {
    nowMs = GEN + DAY;
    const res = await post(seed({ fileKey: null, filePresent: false }));
    expect(res.status).toBe(410);
    expect(res.body).toMatchObject({
      code: 'GONE',
      message: '文件已被清理，请重新生成',
      details: { reason: 'file_deleted' },
    });
    expect(results()).toEqual(['expired']);
    expect(await st.repo.getQuotaUsage(UID, '2026-10-02')).toEqual([]);
  });

  it('AC-G-13 当天第 11 次 429，上海日界重置，不计 ppt_daily', async () => {
    const id = seed();
    for (let i = 0; i < 10; i += 1) expect((await post(id)).status).toBe(200);
    const blocked = await post(id);
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({
      code: 'QUOTA_EXCEEDED',
      message: LIMIT,
      details: { key: 'ppt_link_reissue' },
    });
    expect(db.rows.get(id)).toMatchObject({ linkReissueCount: 10, linkReissueDate: '2026-10-01' });
    nowMs = Date.parse('2026-10-01T16:00:00.000Z');
    expect((await post(id)).status).toBe(200);
    expect(db.rows.get(id)).toMatchObject({ linkReissueCount: 1, linkReissueDate: '2026-10-02' });
    expect(await st.repo.getQuotaUsage(UID, '2026-10-01')).toEqual([]);
    expect(await st.repo.getQuotaUsage(UID, '2026-10-02')).toEqual([]);
    expect(results().filter((item) => item === 'limit')).toEqual(['limit']);
    expect(results().filter((item) => item === 'ok')).toHaveLength(11);
  });

  it('未登录 401，他人项目 404，未完成 409，缺密钥 500，都不计次', async () => {
    const id = seed();
    expect((await post(id, null)).status).toBe(401);
    expect((await post(seed({ userId: OTHER }))).status).toBe(404);
    expect((await post(seed({ status: 'draft' }))).status).toBe(409);
    expect((await post(seed({ status: 'generating' }))).body).toMatchObject({
      code: 'STATE_CONFLICT',
    });
    delete process.env.PPT_DOWNLOAD_SIGN_SECRET;
    expect((await post(id)).status).toBe(500);
    expect(db.rows.get(id)?.linkReissueCount).toBe(0);
    expect(results()).toEqual([]);
  });
});

describe('T76-01 缺密钥先判属主', () => {
  it('空密钥 + 他人项目 → 404', async () => {
    const id = seed({ userId: OTHER });
    process.env.PPT_DOWNLOAD_SIGN_SECRET = '';
    const res = await post(id);
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'NOT_FOUND' });
    expect(results()).toEqual([]);
  });

  it('空密钥 + 不存在 id → 404', async () => {
    process.env.PPT_DOWNLOAD_SIGN_SECRET = '';
    const res = await post(crypto.randomUUID());
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'NOT_FOUND' });
    expect(results()).toEqual([]);
  });

  it('空密钥 + 本人项目 → 500', async () => {
    const id = seed();
    process.env.PPT_DOWNLOAD_SIGN_SECRET = '';
    const res = await post(id);
    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(db.rows.get(id)?.linkReissueCount).toBe(0);
    expect(results()).toEqual([]);
  });

  it('有密钥 + 本人项目 → 200', async () => {
    const id = seed();
    process.env.PPT_DOWNLOAD_SIGN_SECRET = SECRET;
    const res = await post(id);
    expect(res.status).toBe(200);
    expect(typeof res.body?.url).toBe('string');
    expect(db.rows.get(id)?.linkReissueCount).toBe(1);
    expect(results()).toEqual(['ok']);
  });
});
