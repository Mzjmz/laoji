import { beforeEach, describe, expect, it } from 'vitest';
import * as oneR from '@/app/api/v1/conversations/[conversationId]/route';
import * as convR from '@/app/api/v1/conversations/route';
import * as entR from '@/app/api/v1/entries/[entryId]/route';
import * as entsR from '@/app/api/v1/entries/route';
import * as cardR from '@/app/api/v1/job-cards/route';
import * as meR from '@/app/api/v1/me/route';
import * as catsR from '@/app/api/v1/spaces/[spaceId]/categories/route';
import * as spsR from '@/app/api/v1/spaces/route';
import { resolveError, type ApiErrorBody } from '@/lib/errors';
import { setPrepCardDb } from '@/server/prep/cards';
import { call, installMemDeps } from './route-helpers';

installMemDeps();
beforeEach(() => setPrepCardDb(null));

type Body = Record<string, unknown> | null;

function copyKey(body: Body) {
  return resolveError(body as ApiErrorBody).key;
}

async function categoryId() {
  const space = (await call(spsR.POST, 'POST', { body: { name: 'S' } })).body as { id: string };
  const cat = (
    await call(catsR.POST, 'POST', { params: { spaceId: space.id }, body: { name: 'C' } })
  ).body as { id: string };
  return cat.id;
}

async function entryCount() {
  const listed = await call(entsR.GET, 'GET', { path: '/?limit=50' });
  return (listed.body?.items as unknown[]).length;
}

describe('VALIDATION_ERROR 超长 resource', () => {
  it('条目 title、question、content_md 超长带 resource=entry，解析为 entry.too_long', async () => {
    const category_id = await categoryId();
    expect(await entryCount()).toBe(0);

    const title = await call(entsR.POST, 'POST', {
      body: { title: '题'.repeat(101), category_id },
    });
    expect(title.status).toBe(400);
    expect(title.body).toMatchObject({ code: 'VALIDATION_ERROR', message: '参数不正确' });
    expect(title.body?.details).toEqual({
      field: 'title',
      reason: 'max_length_100',
      resource: 'entry',
    });
    expect(copyKey(title.body)).toBe('entry.too_long');
    expect(copyKey(title.body)).not.toBe('prep.title_too_long');

    const question = await call(entsR.POST, 'POST', {
      body: { title: '短标题', category_id, question: '问'.repeat(501) },
    });
    expect(question.status).toBe(400);
    expect(question.body?.details).toEqual({
      field: 'question',
      reason: 'max_length_500',
      resource: 'entry',
    });
    expect(copyKey(question.body)).toBe('entry.too_long');

    const content = await call(entsR.POST, 'POST', {
      body: { title: '短标题', category_id, content_md: '正'.repeat(20001) },
    });
    expect(content.status).toBe(400);
    expect(content.body?.details).toEqual({
      field: 'content_md',
      reason: 'max_length_20000',
      resource: 'entry',
    });
    expect(copyKey(content.body)).toBe('entry.too_long');
    expect(await entryCount()).toBe(0);

    const created = await call(entsR.POST, 'POST', {
      body: { title: '题'.repeat(100), category_id, question: '问'.repeat(500), content_md: '正' },
    });
    expect(created.status).toBe(201);
    const entryId = (created.body as { id: string }).id;

    const patched = await call(entR.PATCH, 'PATCH', {
      params: { entryId },
      body: { version: 1, title: '题'.repeat(101) },
    });
    expect(patched.status).toBe(400);
    expect(patched.body?.details).toEqual({
      field: 'title',
      reason: 'max_length_100',
      resource: 'entry',
    });
    expect(copyKey(patched.body)).toBe('entry.too_long');
    const still = await call(entR.GET, 'GET', { params: { entryId } });
    expect(still.body).toMatchObject({ title: '题'.repeat(100), version: 1 });
  });

  it('条目过短、要点超长不带 resource', async () => {
    const category_id = await categoryId();
    const empty = await call(entsR.POST, 'POST', { body: { title: '   ', category_id } });
    expect(empty.status).toBe(400);
    expect(empty.body?.details).toEqual({ field: 'title', reason: 'min_length_1' });
    expect(copyKey(empty.body)).toBe('common.error');

    const point = await call(entsR.POST, 'POST', {
      body: { title: '短标题', category_id, key_points: ['点'.repeat(101)] },
    });
    expect(point.status).toBe(400);
    expect(point.body?.details).toEqual({ field: 'key_points[0]', reason: 'max_length_100' });
    expect(copyKey(point.body)).toBe('common.too_long');
    expect(await entryCount()).toBe(0);
  });

  it('昵称超长带 resource=profile，解析为 profile.nickname_too_long', async () => {
    const before = await call(meR.GET, 'GET');
    expect(before.body).toMatchObject({ nickname: null });

    const long = await call(meR.PATCH, 'PATCH', { body: { nickname: ` ${'名'.repeat(21)} ` } });
    expect(long.status).toBe(400);
    expect(long.body).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(long.body?.details).toEqual({
      field: 'nickname',
      reason: 'max_length_20',
      resource: 'profile',
    });
    expect(copyKey(long.body)).toBe('profile.nickname_too_long');
    expect(resolveError(long.body as ApiErrorBody).text).toBe('昵称最多 20 个字');
    expect((await call(meR.GET, 'GET')).body).toMatchObject({ nickname: null });

    const ok = await call(meR.PATCH, 'PATCH', { body: { nickname: ` ${'名'.repeat(20)} ` } });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ nickname: '名'.repeat(20) });

    const blank = await call(meR.PATCH, 'PATCH', { body: { nickname: '   ' } });
    expect(blank.status).toBe(400);
    expect(blank.body?.details).toEqual({ field: 'nickname', reason: 'min_length_1' });
    expect(copyKey(blank.body)).not.toBe('profile.nickname_too_long');
  });

  it('会话改名超长带 resource=conversation，书名和作者不加', async () => {
    const created = await call(convR.POST, 'POST', { body: { type: 'chat' } });
    expect(created.status).toBe(201);
    const conversationId = (created.body as { id: string }).id;

    const fifty = '话'.repeat(50);
    const ok = await call(oneR.PATCH, 'PATCH', {
      params: { conversationId },
      body: { title: fifty },
    });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ title: fifty });

    const renamed = await call(oneR.PATCH, 'PATCH', {
      params: { conversationId },
      body: { title: '话'.repeat(51) },
    });
    expect(renamed.status).toBe(400);
    expect(renamed.body?.details).toEqual({
      field: 'title',
      reason: 'max_length_50',
      resource: 'conversation',
    });
    const still = await call(oneR.GET, 'GET', { params: { conversationId } });
    expect(still.body).toMatchObject({ title: fifty });

    const book = await call(convR.POST, 'POST', {
      body: { type: 'reading', book_title: '书'.repeat(51), book_author: '作者' },
    });
    expect(book.status).toBe(400);
    expect(book.body?.details).toEqual({ field: 'book_title', reason: 'max_length_50' });
    expect(copyKey(book.body)).toBe('conversation.book_title_too_long');

    const author = await call(convR.POST, 'POST', {
      body: { type: 'reading', book_title: '书名', book_author: '人'.repeat(51) },
    });
    expect(author.status).toBe(400);
    expect(author.body?.details).toEqual({ field: 'book_author', reason: 'max_length_50' });
    expect(copyKey(author.body)).toBe('conversation.book_author_too_long');

    const q = await call(convR.GET, 'GET', { path: `/?type=chat&q=${'q'.repeat(101)}` });
    expect(q.status).toBe(400);
    expect(q.body?.details).toEqual({ field: 'q', reason: 'max_length_100' });
    expect(copyKey(q.body)).toBe('common.too_long');
  });

  it.fails('DEFECT: 会话改名超长应解析为 common.too_long', async () => {
    // DEFECT: resolveError 先取对照表 field=title；reason=max_length* 的单 key 行
    //（prep.title_too_long）。resource=conversation 到不了 chooseKey 的 common.too_long。
    // 本任务不改 src/lib/errors.ts，也不改 error-map。响应体已带 resource=conversation。
    const created = await call(convR.POST, 'POST', { body: { type: 'chat' } });
    const conversationId = (created.body as { id: string }).id;
    const renamed = await call(oneR.PATCH, 'PATCH', {
      params: { conversationId },
      body: { title: '话'.repeat(51) },
    });
    expect(copyKey(renamed.body)).toBe('common.too_long');
  });

  it('岗位卡 title、company、jd_text 超长仍不带 resource', async () => {
    const jd = '岗'.repeat(60);
    const title = await call(cardR.POST, 'POST', { body: { jd_text: jd, title: '题'.repeat(51) } });
    expect(title.status).toBe(400);
    expect(title.body?.details).toEqual({ field: 'title', reason: 'max_length_50' });
    expect(copyKey(title.body)).toBe('prep.title_too_long');

    const company = await call(cardR.POST, 'POST', {
      body: { jd_text: jd, company: '司'.repeat(51) },
    });
    expect(company.status).toBe(400);
    expect(company.body?.details).toEqual({ field: 'company', reason: 'max_length_50' });
    expect(copyKey(company.body)).toBe('prep.company_too_long');

    const longJd = await call(cardR.POST, 'POST', { body: { jd_text: '岗'.repeat(20001) } });
    expect(longJd.status).toBe(400);
    expect(longJd.body?.details).toEqual({ field: 'jd_text', reason: 'max_length_20000' });
    expect(copyKey(longJd.body)).toBe('prep.jd_too_long');
  });
});
