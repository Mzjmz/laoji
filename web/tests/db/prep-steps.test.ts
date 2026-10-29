import { beforeAll, describe, expect, it } from 'vitest';
import { server } from '@/mocks/node';
import { SupabaseJobCardRepo, type UploadFileCardSource } from '@/server/prep/repo/supabase';
import type {
  AnalyzeStatus,
  JobCardInsert,
  JobCardRow,
  StepStatus,
} from '@/server/prep/repo/types';
import { gate, withUsers, type LocalDb } from './local';

/**
 * 真库：岗位卡步骤写入（不含删除）。
 * applyMatch / applyPlan / applyQuestions 写入后 get 与返回行一致。
 * updateStepStatus 回写 analyze_status；非法步骤抛错且不落库。
 * readUploadFile 本人可读，他人 null。跨用户 apply* 不改行。
 * 不调用 delete，不写 jd_text，不测 retry。
 * 没有本机 URL 时 gate() 跳过，不连接远程库。只清理本次创建的用户。
 */
const opened = gate();
const JD = '岗'.repeat(50);
const SNAP = '脱敏后的简历正文';
const PENDING: StepStatus = { breakdown: 'pending', match: 'pending', plan: 'pending' };

function st(over: Partial<StepStatus>): StepStatus {
  return { ...PENDING, ...over };
}

function cardInput(userId: string): JobCardInsert {
  return { user_id: userId, title: '数据开发', company: '老己', jd_text: JD };
}

async function readBack(
  repo: SupabaseJobCardRepo,
  userId: string,
  id: string,
  row: JobCardRow | null,
): Promise<JobCardRow> {
  if (!row) throw new Error('write missing');
  expect(row.jd_text).toBe(JD);
  expect(row.deleted_at).toBeNull();
  expect(await repo.get(userId, id)).toEqual(row);
  return row;
}

describe('岗位卡步骤写入真库', () => {
  if (!opened.db) {
    it.skip(opened.skip, () => {});
    return;
  }
  const db: LocalDb = opened.db;
  beforeAll(() => {
    server.close();
  });

  it('applyMatch 写入后 get 读回一致，非法分数依据不落库', async () => {
    await withUsers(db, async ({ a }) => {
      const repo = new SupabaseJobCardRepo(a.client);
      const created = await repo.create(cardInput(a.id));
      const matchJson = { score: 80, basis: 'resume' };
      const matched = await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyMatch(a.id, created.id, {
          step_status: st({ breakdown: 'ok', match: 'ok' }),
          match_json: matchJson,
          match_score: 80,
          match_basis: 'resume',
          confidence: 'normal',
          last_error: null,
        }),
      );
      expect(matched).toMatchObject({
        analyze_status: 'generating',
        match_score: 80,
        match_basis: 'resume',
        confidence: 'normal',
        last_error: null,
        title: '数据开发',
      });
      expect(matched.match_json).toEqual({ score: 80, basis: 'resume' });
      const snap = structuredClone(matched);
      matchJson.score = 1;
      (matched.match_json as { score: number }).score = 2;
      expect(await repo.get(a.id, created.id)).toEqual(snap);

      const kept = await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyMatch(a.id, created.id, {
          step_status: st({ breakdown: 'ok', match: 'ok' }),
          last_error: 'temp',
        }),
      );
      expect(kept).toMatchObject({ match_score: 80, match_basis: 'resume', last_error: 'temp' });

      const zero = await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyMatch(a.id, created.id, {
          step_status: st({ breakdown: 'ok', match: 'ok' }),
          match_json: { score: 0, basis: 'resume' },
          match_score: 0,
          match_basis: 'resume',
          confidence: 'low',
          last_error: null,
        }),
      );
      expect(zero.match_score).toBe(0);

      const cleared = await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyMatch(a.id, created.id, {
          step_status: st({ breakdown: 'ok', match: 'failed', plan: 'skipped' }),
          match_json: null,
          match_score: null,
          match_basis: null,
          confidence: null,
          last_error: 'prep.failed',
        }),
      );
      expect(cleared).toMatchObject({
        analyze_status: 'partial',
        match_json: null,
        match_score: null,
        match_basis: null,
        confidence: null,
      });

      const kb = await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyMatch(a.id, created.id, {
          step_status: st({ breakdown: 'ok', match: 'ok' }),
          match_json: { score: 40, basis: 'kb' },
          match_score: 40,
          match_basis: 'kb',
          confidence: 'low',
          last_error: null,
        }),
      );
      expect(kb).toMatchObject({
        match_basis: 'kb',
        confidence: 'low',
        analyze_status: 'generating',
      });

      await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyMatch(a.id, created.id, {
          step_status: st({ breakdown: 'ok', match: 'ok' }),
          match_json: { score: 30, basis: 'self' },
          match_score: 30,
          match_basis: 'self',
          confidence: 'low',
          last_error: null,
        }),
      );

      const none = await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyMatch(a.id, created.id, {
          step_status: st({ breakdown: 'ok', match: 'skipped', plan: 'skipped' }),
          match_json: null,
          match_score: null,
          match_basis: 'none',
          confidence: null,
          last_error: null,
        }),
      );
      expect(none).toMatchObject({
        match_basis: 'none',
        match_score: null,
        analyze_status: 'partial',
      });

      const before = await repo.get(a.id, created.id);
      await expect(
        repo.applyMatch(a.id, created.id, {
          step_status: st({ breakdown: 'ok', match: 'ok' }),
          match_json: { score: 40, basis: 'kb' },
          match_score: 40,
          match_basis: 'kb',
          confidence: 'normal',
          last_error: null,
        }),
      ).rejects.toThrow(/^db error 23514$/);
      expect(await repo.get(a.id, created.id)).toEqual(before);
    });
  }, 60_000);

  it('applyPlan 写入后 get 读回一致，清单替换保留 strategy', async () => {
    await withUsers(db, async ({ a }) => {
      const repo = new SupabaseJobCardRepo(a.client);
      const created = await repo.create(cardInput(a.id));
      await repo.applyMatch(a.id, created.id, {
        step_status: st({ breakdown: 'ok', match: 'ok' }),
        match_json: { score: 80, basis: 'resume' },
        match_score: 80,
        match_basis: 'resume',
        confidence: 'normal',
        last_error: null,
      });
      const running = await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyPlan(a.id, created.id, {
          step_status: st({ breakdown: 'ok', match: 'ok', plan: 'running' }),
          last_error: null,
          progress: 0,
        }),
      );
      expect(running).toMatchObject({
        analyze_status: 'generating',
        progress: 0,
        plan_json: null,
        match_score: 80,
      });

      const checklist = [{ id: 'c1', text: '看 JD', done: false, target_category_id: null }];
      const planned = await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyPlan(a.id, created.id, {
          step_status: st({ breakdown: 'ok', match: 'ok', plan: 'ok' }),
          plan_json: {
            checklist,
            strategy: [{ title: '稳', why: '因为', action: '做', follow_up: '再看' }],
          },
          last_error: null,
          progress: 100,
        }),
      );
      expect(planned).toMatchObject({
        analyze_status: 'ready',
        progress: 100,
        match_basis: 'resume',
      });
      checklist[0]!.text = '改入参';
      const toggled = [{ id: 'c1', text: '看 JD', done: true, target_category_id: null }];
      const checked = await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyPlan(a.id, created.id, {
          checklist: toggled,
        }),
      );
      expect(checked.analyze_status).toBe('ready');
      expect(checked.step_status).toEqual(st({ breakdown: 'ok', match: 'ok', plan: 'ok' }));
      expect(checked.plan_json).toEqual({
        checklist: [{ id: 'c1', text: '看 JD', done: true, target_category_id: null }],
        strategy: [{ title: '稳', why: '因为', action: '做', follow_up: '再看' }],
      });
      toggled[0]!.done = false;
      expect((await repo.get(a.id, created.id))?.plan_json).toEqual(checked.plan_json);

      const replaced = await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyPlan(a.id, created.id, {
          plan_json: { strategy: [{ title: '新' }], checklist: [{ id: 'old' }] },
          checklist: [{ id: 'c2', text: '新项', done: true, target_category_id: null }],
        }),
      );
      expect(replaced.plan_json).toEqual({
        strategy: [{ title: '新' }],
        checklist: [{ id: 'c2', text: '新项', done: true, target_category_id: null }],
      });
      expect(replaced.match_score).toBe(80);

      const zero = await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyPlan(a.id, created.id, {
          progress: 0,
          last_error: 'prep.failed',
        }),
      );
      expect(zero).toMatchObject({
        progress: 0,
        last_error: 'prep.failed',
        analyze_status: 'ready',
      });
      expect(zero.plan_json).toEqual(replaced.plan_json);

      const onlyList = await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyPlan(a.id, created.id, {
          plan_json: null,
          checklist: [{ id: 'c3', text: '只清单', done: false, target_category_id: null }],
        }),
      );
      expect(onlyList.plan_json).toEqual({
        checklist: [{ id: 'c3', text: '只清单', done: false, target_category_id: null }],
      });
      expect(await repo.applyPlan(a.id, crypto.randomUUID(), { progress: 100 })).toBeNull();
      expect(await repo.get(a.id, created.id)).toEqual(onlyList);
    });
  }, 60_000);

  it('applyQuestions 写入后 get 读回一致，未传列保持原值', async () => {
    await withUsers(db, async ({ a }) => {
      const repo = new SupabaseJobCardRepo(a.client);
      const created = await repo.create(cardInput(a.id));
      await repo.applyPlan(a.id, created.id, {
        plan_json: { strategy: [{ title: '稳' }], checklist: [] },
        progress: 0,
      });
      const generating = await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyQuestions(a.id, created.id, {
          questions_status: 'generating',
          progress: 50,
          last_error: null,
          config_snapshot: { feature_questions_enabled: true, jobprep_daily: 3 },
        }),
      );
      expect(generating).toMatchObject({
        questions_status: 'generating',
        questions_json: null,
        generic_questions: false,
        progress: 50,
        analyze_status: 'none',
      });
      expect(generating.plan_json).toEqual({ strategy: [{ title: '稳' }], checklist: [] });
      expect(generating.config_snapshot).toEqual({
        feature_questions_enabled: true,
        jobprep_daily: 3,
      });

      const questions = [{ id: 'q1', stem: '题', status: 'new' }];
      const ready = await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyQuestions(a.id, created.id, {
          questions_status: 'ready',
          questions_json: questions,
          generic_questions: true,
          progress: 100,
          last_error: null,
        }),
      );
      expect(ready).toMatchObject({
        questions_status: 'ready',
        generic_questions: true,
        progress: 100,
      });
      questions[0]!.status = '改入参';
      (ready.questions_json as { status: string }[])[0]!.status = '改返回';
      const stored = await repo.get(a.id, created.id);
      expect(stored?.questions_json).toEqual([{ id: 'q1', stem: '题', status: 'new' }]);

      const practiced = await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyQuestions(a.id, created.id, {
          questions_json: [{ id: 'q1', stem: '题', status: 'practiced' }],
        }),
      );
      expect(practiced).toMatchObject({
        questions_status: 'ready',
        generic_questions: true,
        progress: 100,
      });

      const genericOff = await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyQuestions(a.id, created.id, {
          generic_questions: false,
        }),
      );
      expect(genericOff.questions_json).toEqual(practiced.questions_json);
      expect(genericOff.plan_json).toEqual(generating.plan_json);

      const touch = await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyQuestions(a.id, created.id, {}),
      );
      const { updated_at: touchedAt, ...touchedRest } = touch;
      const { updated_at: prevAt, ...prevRest } = genericOff;
      expect(Date.parse(touchedAt)).toBeGreaterThan(Date.parse(prevAt));
      expect(touchedRest).toEqual(prevRest);

      const back = await readBack(
        repo,
        a.id,
        created.id,
        await repo.applyQuestions(a.id, created.id, {
          questions_status: 'none',
        }),
      );
      expect(back.questions_status).toBe('none');
      expect(back.questions_json).toEqual(practiced.questions_json);

      const before = await repo.get(a.id, created.id);
      await expect(
        repo.applyQuestions(a.id, created.id, {
          questions_status: 'bogus' as JobCardRow['questions_status'],
        }),
      ).rejects.toThrow(/^db error 23514$/);
      expect(await repo.get(a.id, created.id)).toEqual(before);
    });
  }, 60_000);

  it('updateStepStatus 按步骤回写 analyze_status，非法步骤不落库', async () => {
    await withUsers(db, async ({ a }) => {
      const repo = new SupabaseJobCardRepo(a.client);
      const created = await repo.create(cardInput(a.id));
      await repo.applyMatch(a.id, created.id, {
        step_status: st({ breakdown: 'ok', match: 'ok' }),
        match_json: { score: 80, basis: 'resume' },
        match_score: 80,
        match_basis: 'resume',
        confidence: 'normal',
        last_error: null,
      });
      const flow: Array<[StepStatus, AnalyzeStatus]> = [
        [st({ breakdown: 'running' }), 'generating'],
        [st({ breakdown: 'ok' }), 'generating'],
        [st({ breakdown: 'ok', match: 'running' }), 'generating'],
        [st({ breakdown: 'ok', match: 'ok' }), 'generating'],
        [st({ breakdown: 'ok', match: 'ok', plan: 'running' }), 'generating'],
        [st({ breakdown: 'ok', match: 'ok', plan: 'ok' }), 'ready'],
        [st({ breakdown: 'ok', match: 'failed', plan: 'skipped' }), 'partial'],
        [st({ breakdown: 'ok', match: 'ok', plan: 'failed' }), 'partial'],
        [st({ breakdown: 'ok', match: 'skipped', plan: 'skipped' }), 'partial'],
        [st({ breakdown: 'failed', match: 'skipped', plan: 'skipped' }), 'failed'],
        [PENDING, 'none'],
      ];
      for (const [step, status] of flow) {
        const saved = await readBack(
          repo,
          a.id,
          created.id,
          await repo.updateStepStatus(a.id, created.id, step),
        );
        expect(saved.step_status).toEqual(step);
        expect(saved.analyze_status).toBe(status);
        expect(saved).toMatchObject({ match_score: 80, match_basis: 'resume', jd_text: JD });
      }
      const snap = await repo.get(a.id, created.id);
      const illegal = [
        { breakdown: 'skipped', match: 'pending', plan: 'pending' },
        { breakdown: 'ok', match: 'done', plan: 'pending' },
        { breakdown: 'ok', match: 'ok', plan: 'paused' },
        { breakdown: 'pending', match: 'pending' },
        null,
      ];
      for (const step of illegal) {
        await expect(
          repo.updateStepStatus(a.id, created.id, step as StepStatus),
        ).rejects.toMatchObject({
          name: 'JobCardConstraintError',
          field: 'step_status',
          reason: 'invalid',
        });
        expect(await repo.get(a.id, created.id)).toEqual(snap);
      }
      expect(await repo.updateStepStatus(a.id, crypto.randomUUID(), PENDING)).toBeNull();
      expect(await repo.get(a.id, created.id)).toEqual(snap);
    });
  }, 60_000);

  it('readUploadFile 本人可读，他人 null', async () => {
    await withUsers(db, async ({ a, b }) => {
      const repoA = new SupabaseJobCardRepo(a.client);
      const repoB = new SupabaseJobCardRepo(b.client);
      const inserted = await a.client
        .from('upload_file')
        .insert([
          {
            user_id: a.id,
            purpose: 'resume',
            filename: 'resume.pdf',
            mime: 'application/pdf',
            size: 12,
            storage_key: `${a.id}/${crypto.randomUUID()}.pdf`,
            parse_status: 'done',
            redact_status: 'ok',
            resume_text_redacted: SNAP,
            extracted_text: null,
          },
          {
            user_id: a.id,
            purpose: 'jd',
            filename: 'jd.txt',
            mime: 'text/plain',
            size: 8,
            storage_key: `${a.id}/${crypto.randomUUID()}.txt`,
            parse_status: 'done',
            extracted_text: '抽出的岗位说明',
          },
        ])
        .select('id,purpose');
      if (inserted.error || !inserted.data)
        throw new Error(`upload_file ${inserted.error?.code ?? 'missing'}`);
      const resumeId = inserted.data.find((row) => row.purpose === 'resume')?.id;
      const jdId = inserted.data.find((row) => row.purpose === 'jd')?.id;
      if (!resumeId || !jdId) throw new Error('upload_file id missing');
      const resume: UploadFileCardSource = {
        id: resumeId,
        user_id: a.id,
        purpose: 'resume',
        parse_status: 'done',
        redact_status: 'ok',
        redact_fail_reason: null,
        extracted_text: null,
        resume_text_redacted: SNAP,
        resume_deleted_at: null,
        file_deleted_at: null,
      };
      const jd: UploadFileCardSource = {
        id: jdId,
        user_id: a.id,
        purpose: 'jd',
        parse_status: 'done',
        redact_status: null,
        redact_fail_reason: null,
        extracted_text: '抽出的岗位说明',
        resume_text_redacted: null,
        resume_deleted_at: null,
        file_deleted_at: null,
      };
      expect(await repoA.readUploadFile(a.id, resumeId)).toEqual(resume);
      expect(await repoA.readUploadFile(a.id, jdId)).toEqual(jd);
      expect(await repoA.readUploadFile(b.id, resumeId)).toBeNull();
      expect(await repoB.readUploadFile(a.id, resumeId)).toBeNull();
      expect(await repoB.readUploadFile(b.id, resumeId)).toBeNull();
      expect(await repoB.readUploadFile(a.id, jdId)).toBeNull();
      expect(await repoA.readUploadFile(a.id, crypto.randomUUID())).toBeNull();
    });
  }, 60_000);

  it('跨用户 apply* 返回 null，原行不变', async () => {
    await withUsers(db, async ({ a, b }) => {
      const repoA = new SupabaseJobCardRepo(a.client);
      const repoB = new SupabaseJobCardRepo(b.client);
      const created = await repoA.create(cardInput(a.id));
      await repoA.applyMatch(a.id, created.id, {
        step_status: st({ breakdown: 'ok', match: 'ok' }),
        match_json: { score: 80, basis: 'resume' },
        match_score: 80,
        match_basis: 'resume',
        confidence: 'normal',
        last_error: null,
      });
      await repoA.applyPlan(a.id, created.id, {
        step_status: st({ breakdown: 'ok', match: 'ok', plan: 'ok' }),
        plan_json: {
          checklist: [{ id: 'c1', text: '看 JD', done: false, target_category_id: null }],
        },
        progress: 100,
        last_error: null,
      });
      await repoA.applyQuestions(a.id, created.id, {
        questions_status: 'ready',
        questions_json: [{ id: 'q1', stem: '题', status: 'new' }],
        generic_questions: false,
        progress: 100,
        last_error: null,
      });
      const before = await repoA.get(a.id, created.id);
      const stolen = st({ breakdown: 'failed', match: 'skipped', plan: 'skipped' });
      expect(
        await repoB.applyMatch(a.id, created.id, {
          step_status: stolen,
          match_json: { score: 1 },
          match_score: 1,
          match_basis: 'resume',
          confidence: 'low',
          last_error: 'x',
        }),
      ).toBeNull();
      expect(
        await repoB.applyMatch(b.id, created.id, {
          step_status: stolen,
          match_score: 1,
          match_basis: 'resume',
          confidence: 'low',
        }),
      ).toBeNull();
      expect(
        await repoB.applyPlan(a.id, created.id, {
          checklist: [{ id: 'stolen', text: '改', done: true, target_category_id: null }],
          progress: 0,
          last_error: 'x',
        }),
      ).toBeNull();
      expect(await repoB.applyPlan(b.id, created.id, { progress: 0 })).toBeNull();
      expect(
        await repoB.applyQuestions(a.id, created.id, {
          questions_status: 'failed',
          questions_json: null,
          generic_questions: true,
        }),
      ).toBeNull();
      expect(
        await repoB.applyQuestions(b.id, created.id, { questions_status: 'failed' }),
      ).toBeNull();
      expect(
        await repoB.applyBreakdown(a.id, created.id, {
          step_status: stolen,
          breakdown_json: { summary: '别动' },
          last_error: 'x',
        }),
      ).toBeNull();
      expect(
        await repoB.applyBreakdown(b.id, created.id, {
          step_status: stolen,
          last_error: 'x',
        }),
      ).toBeNull();
      expect(await repoB.updateStepStatus(b.id, created.id, stolen)).toBeNull();
      expect(await repoB.get(a.id, created.id)).toBeNull();
      expect(await repoB.get(b.id, created.id)).toBeNull();
      const after = await repoA.get(a.id, created.id);
      expect(after).toEqual(before);
      expect(after?.jd_text).toBe(JD);
      expect(after?.match_score).toBe(80);
      expect(after?.questions_status).toBe('ready');
    });
  }, 60_000);
});
