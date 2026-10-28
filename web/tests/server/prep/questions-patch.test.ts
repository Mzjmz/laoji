/** AC-09-15：PATCH 单题练习状态；别人的卡 404；不计 questions_daily。 */
import { describe, expect, it } from 'vitest';
import { GET as getCard } from '@/app/api/v1/job-cards/[jobCardId]/route';
import { PATCH as patchQuestion } from '@/app/api/v1/job-cards/[jobCardId]/questions/[questionId]/route';
import { OTHER, UID } from '../kb/helpers';
import { call } from '../kb/route-helpers';
import { JD, install, questionsOf, usage, useQuestionsHarness } from './questions-fixture';

const Q1 = '00000000-0000-4000-8000-0000000000a1';
const Q2 = '00000000-0000-4000-8000-0000000000a2';
const FOREIGN_Q = '00000000-0000-4000-8000-0000000000b1';
const MISSING_Q = '00000000-0000-4000-8000-000000000088';

function item(id: string, status = 'unpracticed') {
  return {
    id,
    category: 'project',
    stem: `题干 ${id.slice(-2)}`,
    skill: 'Hive',
    basis: 'jd',
    entry_ids: [] as string[],
    points: ['先写定义'],
    status,
  };
}

async function seed(userId: string, ids: string[]) {
  const harness = install();
  const card = await harness.db.repo.create({
    user_id: userId,
    title: userId === UID ? '数据开发' : '他人岗位',
    jd_text: JD,
  });
  await harness.db.repo.applyQuestions(userId, card.id, {
    questions_status: 'ready',
    questions_json: ids.map((id) => item(id)),
    generic_questions: false,
    progress: 100,
  });
  return { ...harness, card };
}

function patch(cardId: string, questionId: string, body: unknown, token?: string | null) {
  return call(patchQuestion, 'PATCH', {
    path: `/api/v1/job-cards/${cardId}/questions/${questionId}`,
    params: { jobCardId: cardId, questionId },
    body,
    ...(token === undefined ? {} : { token }),
  });
}

describe('单题练习状态', () => {
  useQuestionsHarness();

  it('AC-09-15 未练习、已看、已掌握经 PATCH 保存，刷新后仍在，邻题和额度不变', async () => {
    const { repo, db, provider, card } = await seed(UID, [Q1, Q2]);
    for (const status of ['viewed', 'mastered', 'unpracticed'] as const) {
      const res = await patch(card.id, Q1, { status });
      expect(res.status).toBe(204);
      expect(res.body).toBeNull();
      const again = await call(getCard, 'GET', { params: { jobCardId: card.id } });
      expect(again.status).toBe(200);
      const list = questionsOf(again.body);
      expect(list.find((question) => question.id === Q1)?.status).toBe(status);
      expect(list.find((question) => question.id === Q2)).toMatchObject({
        status: 'unpracticed',
        stem: '题干 a2',
        points: ['先写定义'],
        entry_ids: [],
      });
    }
    const stored = await db.repo.get(UID, card.id);
    expect(stored).toMatchObject({
      questions_status: 'ready',
      generic_questions: false,
      progress: 100,
    });
    expect(provider.calls).toHaveLength(0);
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
  });

  it('AC-09-15 别人的岗位卡 PATCH 返回 404，对方题目状态不变', async () => {
    const { repo, db, provider, card } = await seed(UID, [Q1]);
    const other = await db.repo.create({ user_id: OTHER, title: '他人岗位', jd_text: JD });
    await db.repo.applyQuestions(OTHER, other.id, {
      questions_status: 'ready',
      questions_json: [item(FOREIGN_Q)],
      progress: 100,
    });
    const cross = await patch(other.id, FOREIGN_Q, { status: 'mastered' });
    expect(cross.status).toBe(404);
    expect(cross.body).toMatchObject({ code: 'NOT_FOUND' });
    expect((await db.repo.get(OTHER, other.id))?.questions_json).toEqual([item(FOREIGN_Q)]);
    const swapped = await patch(card.id, FOREIGN_Q, { status: 'viewed' });
    expect(swapped.status).toBe(404);
    expect(swapped.body).toMatchObject({ code: 'NOT_FOUND' });
    const own = await call(getCard, 'GET', { params: { jobCardId: card.id } });
    expect(questionsOf(own.body)[0]?.status).toBe('unpracticed');
    expect(provider.calls).toHaveLength(0);
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
  });

  it('AC-09-15 缺卡、缺题、未登录和非法状态都不改已存题', async () => {
    const { repo, db, card } = await seed(UID, [Q1]);
    const bare = await db.repo.create({ user_id: UID, title: '还没押题', jd_text: JD });
    const missingCard = await patch(crypto.randomUUID(), Q1, { status: 'viewed' });
    expect(missingCard.status).toBe(404);
    expect(missingCard.body).toMatchObject({ code: 'NOT_FOUND' });
    const noQuestions = await patch(bare.id, Q1, { status: 'viewed' });
    expect(noQuestions.status).toBe(404);
    const missingQuestion = await patch(card.id, MISSING_Q, { status: 'viewed' });
    expect(missingQuestion.status).toBe(404);
    expect(missingQuestion.body).toMatchObject({ code: 'NOT_FOUND' });
    const anon = await patch(card.id, Q1, { status: 'mastered' }, null);
    expect(anon.status).toBe(401);
    expect(anon.body).toMatchObject({ code: 'UNAUTHORIZED' });
    const bad = await patch(card.id, Q1, { status: 'done' });
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({ code: 'VALIDATION_ERROR', details: { field: 'status' } });
    const empty = await patch(card.id, Q1, {});
    expect(empty.status).toBe(400);
    expect(empty.body).toMatchObject({ code: 'VALIDATION_ERROR', details: { field: 'status' } });
    const got = await call(getCard, 'GET', { params: { jobCardId: card.id } });
    expect(questionsOf(got.body)).toEqual([item(Q1)]);
    expect((await db.repo.get(UID, bare.id))?.questions_json).toBeNull();
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
  });
});
