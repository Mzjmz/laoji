/** AC-09-10b / AC-09-15：questions_daily 用尽置灰；六类考察点可改练习状态并在刷新后仍在。 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GET as getCard } from '@/app/api/v1/job-cards/[jobCardId]/route';
import { PATCH as patchQuestion } from '@/app/api/v1/job-cards/[jobCardId]/questions/[questionId]/route';
import { resolveError, type ApiErrorBody } from '@/lib/errors';
import { OTHER, UID } from '../kb/helpers';
import { call } from '../kb/route-helpers';
import {
  DAY,
  ENTRY,
  JD,
  SNAP,
  install,
  note,
  pack,
  post,
  questionsOf,
  ready,
  usage,
  useQuestionsHarness,
} from './questions-fixture';

describe('押题练习与额度', () => {
  useQuestionsHarness();

  it('AC-09-15 六类都有考察点，命中条目保留 entry_ids，PATCH 后刷新仍在', async () => {
    const { repo, db, embedder, setBody } = install();
    const own = await note(repo, UID, ENTRY);
    const foreign = await note(repo, OTHER, '他人项目用Flink做实时计算超过三年');
    const [embedding] = await embedder.embed([[...JD].slice(0, 200).join('')], 'embedding');
    await repo.upsertEmbedding({
      entry_id: own.id,
      chunk_index: 0,
      user_id: UID,
      space_id: own.space_id,
      chunk_text: ENTRY,
      model: embedder.model,
      embedding: embedding!,
    });
    setBody(
      pack([
        { index: 2, patch: { basis: 'entry', quote: ENTRY, entry_ids: [own.id, foreign.id] } },
        {
          index: 3,
          patch: { basis: 'entry', quote: '这段不在条目原文里的长句子', entry_ids: [own.id] },
        },
      ]),
    );
    const card = await ready(db, { resume_snapshot: SNAP, resume_file_id: crypto.randomUUID() });
    const res = await post(card.id);
    expect(res.status).toBe(202);
    const list = questionsOf(res.body);
    expect(new Set(list.map((item) => item.category)).size).toBe(6);
    expect(list.every((item) => item.points.length >= 1 && item.stem.length > 0)).toBe(true);
    const kept = list.filter((item) => item.basis === 'entry');
    expect(kept).toHaveLength(1);
    expect(kept[0]?.entry_ids).toEqual([own.id]);
    expect(list.some((item) => item.entry_ids.includes(foreign.id))).toBe(false);
    const counts = new Map<string, number>();
    for (const item of list) counts.set(item.category, (counts.get(item.category) ?? 0) + 1);
    expect([...counts.values()].reduce((sum, n) => sum + n, 0)).toBe(list.length);
    const target = list[0]!;
    const patched = await call(patchQuestion, 'PATCH', {
      path: `/api/v1/job-cards/${card.id}/questions/${target.id}`,
      params: { jobCardId: card.id, questionId: target.id },
      body: { status: 'mastered' },
    });
    expect(patched.status).toBe(204);
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
    const again = await call(getCard, 'GET', { params: { jobCardId: card.id } });
    const stored = questionsOf(again.body).find((item) => item.id === target.id);
    expect(stored?.status).toBe('mastered');
    const missing = await call(patchQuestion, 'PATCH', {
      path: `/api/v1/job-cards/${card.id}/questions/00000000-0000-4000-8000-000000000088`,
      params: { jobCardId: card.id, questionId: '00000000-0000-4000-8000-000000000088' },
      body: { status: 'viewed' },
    });
    expect(missing.status).toBe(404);
    const bad = await call(patchQuestion, 'PATCH', {
      path: `/api/v1/job-cards/${card.id}/questions/${target.id}`,
      params: { jobCardId: card.id, questionId: target.id },
      body: { status: 'done' },
    });
    expect(bad.status).toBe(400);
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
  });

  it('AC-09-15 重新生成失败不覆盖已有题，也不多扣一次', async () => {
    const { repo, db, setBody } = install();
    const card = await ready(db, { resume_snapshot: SNAP, resume_file_id: crypto.randomUUID() });
    expect((await post(card.id)).status).toBe(202);
    setBody({ questions: [{ category: 'project' }] });
    const again = await post(card.id);
    expect(again.status).toBe(202);
    expect(again.body).toMatchObject({ questions_status: 'ready', generic_questions: false });
    expect(questionsOf(again.body)).toHaveLength(12);
    expect(usage(repo)).toEqual({ used: 1, reserved: 0 });
  });

  it('AC-09-15 生成中再次提交返回 409，不重复预扣', async () => {
    const { repo, db } = install();
    const card = await ready(db);
    await db.repo.applyQuestions(UID, card.id, { questions_status: 'generating' });
    const res = await post(card.id);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'TASK_IN_PROGRESS', details: { phase: 'running' } });
    expect(resolveError(res.body as ApiErrorBody, 'prep').key).toBe('prep.task_in_progress');
    expect(usage(repo)).toEqual({ used: 0, reserved: 0 });
  });

  it('AC-09-10b questions_daily 已用 5 次再生成返回 quota.exhausted（S36），不调模型', async () => {
    const { repo, db, provider } = install();
    repo.usage.set(`${UID}:${DAY}`, [{ key: 'questions_daily', used: 5, reserved: 0 }]);
    const card = await ready(db, { resume_snapshot: SNAP, resume_file_id: crypto.randomUUID() });
    const res = await post(card.id);
    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({
      code: 'QUOTA_EXCEEDED',
      details: { key: 'questions_daily', remaining: 0 },
    });
    const resolved = resolveError(res.body as ApiErrorBody, 'prep');
    expect(resolved.key).toBe('quota.exhausted');
    expect(resolved.cell).toContain('S36');
    expect(resolved.display).toContain('置灰');
    expect(provider.calls).toHaveLength(0);
    expect(usage(repo)).toEqual({ used: 5, reserved: 0 });
    expect((await db.repo.get(UID, card.id))?.questions_json).toBeNull();
  });

  it.fails('AC-09-15 DEFECT: 开关打开后 prep-03 仍重定向，页面分组题数未做', () => {
    // DEFECT: PRD §1.1 在 feature_questions_enabled=true 时 ② 可点、prep-03 可达。
    // 现有 questions/page.tsx 无论开关都 redirect('/prep')，AC-09-12 把灰态锁在一期。
    // 本任务只写押题服务和接口，不改这页，也不改契约。
    const src = readFileSync(
      new URL('../../../src/app/prep/questions/page.tsx', import.meta.url),
      'utf8',
    );
    expect(src).not.toContain("redirect('/prep')");
  });
});
