/** AC-09-4 / AC-09-6：空知识库不拦截；三样材料都没有时只出 JD 通用题。 */
import { describe, expect, it } from 'vitest';
import { resolveError, type ApiErrorBody } from '@/lib/errors';
import { UID } from '../kb/helpers';
import {
  CATS,
  DAY,
  SNAP,
  SELF,
  install,
  note,
  pack,
  post,
  questionsOf,
  ready,
  usage,
  useQuestionsHarness,
} from './questions-fixture';

describe('押题生成', () => {
  useQuestionsHarness();

  it('AC-09-4 有简历且知识库为空时照常生成，不拦截，题目没有条目引用', async () => {
    const { repo, db, provider, setBody } = install();
    setBody(
      pack([
        { index: 0, patch: { basis: 'resume', quote: '三年Hive数仓经验' } },
        {
          index: 1,
          patch: {
            basis: 'entry',
            quote: '这段引用不属于任何条目所以改标',
            entry_ids: ['00000000-0000-4000-8000-0000000000e1'],
          },
        },
      ]),
    );
    const card = await ready(db, { resume_file_id: crypto.randomUUID(), resume_snapshot: SNAP });
    const missing = await post('00000000-0000-4000-8000-000000000099');
    expect(missing.status).toBe(404);
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
    const res = await post(card.id);
    expect(res.status).toBe(202);
    const list = questionsOf(res.body);
    expect(list).toHaveLength(12);
    expect(new Set(list.map((item) => item.category))).toEqual(new Set(CATS));
    expect(list.every((item) => item.entry_ids.length === 0)).toBe(true);
    expect(list.some((item) => item.basis === 'entry')).toBe(false);
    expect(list.some((item) => item.basis === 'resume')).toBe(true);
    expect(res.body).toMatchObject({
      questions_status: 'ready',
      generic_questions: false,
      progress: 100,
    });
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
    const sent = provider.calls[0]!;
    expect(sent.scene).toBe('job_questions');
    const user = sent.messages.find((message) => message.role === 'user')?.content ?? '';
    expect(user).toContain('<jd>');
    expect(user).toContain(SNAP);
    expect(user).not.toContain('00000000-0000-4000-8000-0000000000e1');
    const event = repo.events.find((item) => item.name === 'questions_generate');
    expect(event?.props).toMatchObject({
      job_card_id: card.id,
      question_count: 12,
      generic: false,
    });
    expect(JSON.stringify(event?.props)).not.toContain('题请结合岗位');
  });

  it('AC-09-4 题量不够时失败，questions_daily 释放，不写 questions_json', async () => {
    const { repo, db, provider, setBody } = install();
    setBody({ questions: [] });
    const card = await ready(db, { resume_snapshot: SNAP, resume_file_id: crypto.randomUUID() });
    const res = await post(card.id);
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ questions_status: 'failed', questions: null, progress: 50 });
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
    expect(provider.calls).toHaveLength(1);
    expect((await db.repo.get(UID, card.id))?.questions_json).toBeNull();
  });

  it('AC-09-4 开关关闭时即使已注册生成也不预扣 questions_daily', async () => {
    const { repo, db, provider } = install(false);
    repo.usage.set(`${UID}:${DAY}`, [{ key: 'questions_daily', used: 1, reserved: 0 }]);
    const card = await ready(db, { resume_snapshot: SNAP, resume_file_id: crypto.randomUUID() });
    const res = await post(card.id);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      code: 'FEATURE_DISABLED',
      details: { feature: 'feature_questions_enabled' },
    });
    expect(provider.calls).toHaveLength(0);
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
    expect((await db.repo.get(UID, card.id))?.questions_json).toBeNull();
  });

  it('AC-09-6 无简历、无知识库命中、无自述时只出 JD 通用题', async () => {
    const { repo, db, provider } = install();
    await note(repo, UID, '这是一条和岗位无关的读书笔记');
    const card = await ready(db);
    const res = await post(card.id);
    expect(res.status).toBe(202);
    const list = questionsOf(res.body);
    expect(res.body).toMatchObject({ generic_questions: true, questions_status: 'ready' });
    expect(list.length).toBeGreaterThanOrEqual(10);
    expect(list.length).toBeLessThanOrEqual(20);
    expect(list.every((item) => item.basis === 'jd' && item.entry_ids.length === 0)).toBe(true);
    const user =
      provider.calls[0]?.messages.find((message) => message.role === 'user')?.content ?? '';
    expect(user).toContain('<jd>');
    expect(user).not.toContain('<resume');
    expect(user).not.toContain('<self');
    expect(user).not.toContain('<entry');
    expect(user).not.toContain('读书笔记');
    expect(repo.events.find((item) => item.name === 'questions_generate')?.props).toMatchObject({
      generic: true,
    });
  });

  it('AC-09-6 只有自述时不是通用题，模型仍不拿到知识库条目', async () => {
    const { db, provider } = install();
    const card = await ready(db, { self_intro: SELF });
    const res = await post(card.id);
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ generic_questions: false });
    const user =
      provider.calls[0]?.messages.find((message) => message.role === 'user')?.content ?? '';
    expect(user).toContain('<self>');
    expect(user).toContain(SELF);
    expect(user).not.toContain('<entry');
    expect(user).not.toContain('<resume');
  });

  it('AC-09-4 与岗位解析共用每分钟 2 次，第 3 次不预扣 questions_daily', async () => {
    const { repo, db } = install();
    const card = await ready(db, { resume_snapshot: SNAP, resume_file_id: crypto.randomUUID() });
    expect((await post(card.id)).status).toBe(202);
    expect((await post(card.id)).status).toBe(202);
    const third = await post(card.id);
    expect(third.status).toBe(429);
    expect(third.body).toMatchObject({ code: 'RATE_LIMITED', details: { scope: 'jobprep' } });
    expect(resolveError(third.body as ApiErrorBody, 'prep').key).toBe('prep.too_fast');
    expect(usage(repo)).toEqual({ used: 2, reserved: 0 });
  });
});
