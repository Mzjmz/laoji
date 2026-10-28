/**
 * AC-09-13：面试准备埋点 props 不含 JD、简历、自述、题目文本。
 * 注入到允许键上的 JD（≥50 码点）也丢掉。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as postR from '@/app/api/v1/job-cards/route';
import type { Llm } from '@/server/kb/llm';
import { MockEmbedder } from '@/server/kb/embed';
import { MemoryRepo } from '@/server/kb/repo/memory';
import { filterEventProps } from '@/server/kb/events/whitelist';
import { trackPrepEvent } from '@/server/kb/services/events';
import { LLMError } from '@/server/llm/types';
import {
  generateBreakdown,
  setBreakdownCards,
  setBreakdownFlagReader,
} from '@/server/prep/breakdown';
import { prepCardDb, setPrepCardDb, type PrepFile } from '@/server/prep/cards';
import { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import { memCtx, UID } from '../kb/helpers';
import { call, installMemDeps } from '../kb/route-helpers';

const st = installMemDeps();
const JD = `负责实时指标平台。${'岗'.repeat(50)}`;
const RESUME = '简历快照：熟悉 Flink 与 Hive，这段不进入埋点。';
const INTRO = '自述正文：做过指标治理，这段不进入埋点。';
const QUESTION = `请讲一道与岗位职责相关的场景题。${'题'.repeat(40)}`;

const skills = [
  { name: 'Hive', kind: 'hard', weight: 40 },
  { name: 'Spark', kind: 'hard', weight: 30 },
  { name: '沟通', kind: 'soft', weight: 30 },
];
const good = {
  summary: `这个岗位要做离线数仓。${JD}`,
  skills,
  career_paths: [
    { track: 'tech_expert', desc: '深耕计算引擎' },
    { track: 'biz_expert', desc: '对齐指标口径' },
    { track: 'general', desc: '数据质量可迁移' },
  ],
};

function resumeFile(snapshot: string): string {
  const id = crypto.randomUUID();
  const file: PrepFile = {
    id,
    userId: UID,
    purpose: 'resume',
    parseStatus: 'done',
    redactStatus: 'ok',
    redactFailReason: null,
    extractedText: null,
    snapshot,
    deleted: false,
  };
  prepCardDb().files.set(id, file);
  return id;
}

function llmOf(chat: Llm['chat']): Llm {
  return {
    chat,
    async *stream() {
      throw new Error('unused');
    },
  };
}

async function cardWithSecrets() {
  const repo = new MemoryRepo();
  const cards = new MemoryJobCardRepo(() => new Date('2026-10-28T02:00:00.000Z'));
  setBreakdownCards(cards);
  const card = await cards.create({
    user_id: UID,
    title: '数据开发',
    jd_text: JD,
    self_intro: INTRO,
    resume_snapshot: RESUME,
  });
  return { repo, cards, card };
}

function assertNoBody(blob: string) {
  expect(blob).not.toContain(JD);
  expect(blob).not.toContain(RESUME);
  expect(blob).not.toContain(INTRO);
  expect(blob).not.toContain(QUESTION);
}

describe('面试准备埋点隐私', () => {
  beforeEach(() => {
    setPrepCardDb(null);
    setBreakdownCards(null);
    setBreakdownFlagReader(null);
  });
  afterEach(() => {
    setPrepCardDb(null);
    setBreakdownCards(null);
    setBreakdownFlagReader(null);
  });

  it('AC-09-13 建卡埋点不含 JD、简历和自述', async () => {
    const created = await call(postR.POST, 'POST', {
      body: {
        jd_text: JD,
        title: '数据开发',
        self_intro: INTRO,
        resume_file_id: resumeFile(RESUME),
      },
    });
    expect(created.status).toBe(201);
    const blob = JSON.stringify(st.repo.events);
    assertNoBody(blob);
    expect(st.repo.events.map((e) => e.name)).toEqual(['jobcard_create']);
    expect(st.repo.events[0]?.props).toEqual({
      job_card_id: created.body?.id,
      source: 'paste',
      has_resume: true,
      has_self_intro: true,
      jd_len_bucket: 'lt200',
    });
  });

  it('AC-09-13 步骤 1 成功不把 JD、简历、自述写入埋点', async () => {
    const { repo, card } = await cardWithSecrets();
    const ctx = memCtx(
      repo,
      UID,
      new MockEmbedder(),
      llmOf(async () => ({
        content: JSON.stringify(good),
        model: 'grok-4.7',
        attempts: 1,
        usage: { tokens_in: 1, tokens_cached: 0, tokens_out: 1 },
        cost_usd: 0,
      })),
    );
    const saved = await generateBreakdown(ctx, card.id);
    expect(saved.step_status?.breakdown).toBe('ok');
    assertNoBody(JSON.stringify(repo.events));
    expect(repo.events).toEqual([]);
  });

  it('AC-09-13 步骤 1 失败埋点只有枚举，不含 JD、简历、自述', async () => {
    const { repo, card } = await cardWithSecrets();
    const ctx = memCtx(
      repo,
      UID,
      new MockEmbedder(),
      llmOf(async () => {
        throw new LLMError('AI_TIMEOUT', 504, `${JD}\n${RESUME}\n${INTRO}`);
      }),
    );
    const saved = await generateBreakdown(ctx, card.id);
    expect(saved.step_status?.breakdown).toBe('failed');
    const blob = JSON.stringify(repo.events);
    assertNoBody(blob);
    expect(repo.events.map((e) => ({ name: e.name, props: e.props }))).toEqual([
      {
        name: 'jd_analyze_step_fail',
        props: { step: 'breakdown', fail_reason: 'timeout' },
      },
      {
        name: 'jd_analyze_fail',
        props: { job_card_id: card.id, duration_ms: 0, skill_count: 0, fail_reason: 'step1' },
      },
    ]);
  });

  it('AC-09-13 注入的 JD、简历、自述和题目文本被丢掉', async () => {
    expect(
      filterEventProps(
        'jobcard_create',
        {
          job_card_id: UID,
          source: JD,
          has_resume: true,
          has_self_intro: false,
          jd_len_bucket: 'lt200',
          jd_text: JD,
          page: JD,
        },
        'server',
      ),
    ).toEqual({
      job_card_id: UID,
      has_resume: true,
      has_self_intro: false,
      jd_len_bucket: 'lt200',
    });
    expect(
      filterEventProps(
        'question_expand',
        { category: QUESTION, status: 'viewed', question_text: QUESTION },
        'client',
      ),
    ).toEqual({ status: 'viewed' });

    const repo = new MemoryRepo();
    await trackPrepEvent(
      repo,
      UID,
      'jd_analyze_fail',
      {
        job_card_id: UID,
        duration_ms: 12,
        skill_count: 3,
        fail_reason: INTRO,
        resume_snapshot: RESUME,
        self_intro: INTRO,
      },
      [JD, RESUME, INTRO],
    );
    const blob = JSON.stringify(repo.events);
    assertNoBody(blob);
    expect(repo.events[0]?.props).toEqual({
      job_card_id: UID,
      duration_ms: 12,
      skill_count: 3,
    });
  });
});
