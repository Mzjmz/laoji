import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as postBreakdown } from '@/app/api/v1/job-cards/[jobCardId]/breakdown/route';
import { POST as postMatch } from '@/app/api/v1/job-cards/[jobCardId]/match/route';
import { PATCH as patchCard } from '@/app/api/v1/job-cards/[jobCardId]/route';
import { POST as postCards } from '@/app/api/v1/job-cards/route';
import { clearRateLimitMemory } from '@/server/http/rate-limit';
import { logResumeRedactGuardHit } from '@/server/resume/guard-log';
import { MockLlm } from '@/server/kb/llm';
import type { GatewayRequest } from '@/server/llm/gateway';
import { setBreakdownCards, setBreakdownFlagReader } from '@/server/prep/breakdown';
import { prepCardDb, setPrepCardDb, type PrepFile } from '@/server/prep/cards';
import { setMatchCards, setMatchRedact } from '@/server/prep/match-service';
import { MemoryPrepReservationRepo, setPrepReservations } from '@/server/prep/pipeline';
import type { CardRedactFailReason, CardRedactStatus } from '@/server/prep/repo/types';
import { UID } from '../kb/helpers';
import { call, installMemDeps } from '../kb/route-helpers';

const st = installMemDeps();
const JD = '岗'.repeat(50);
const PHONE = '13812345678';
const CLEAN = '熟悉 Java 并发与 JVM 调优，做过容量规划';
const DAY = '2026-10-28';
const SKILLS = [
  { name: 'Hive', kind: 'hard' as const, weight: 40 },
  { name: 'Spark', kind: 'hard' as const, weight: 30 },
  { name: '沟通', kind: 'soft' as const, weight: 30 },
];
const BREAKDOWN = {
  summary: '这个岗位要做离线数仓和指标口径。',
  skills: SKILLS,
  career_paths: [
    { track: 'tech_expert', desc: '深耕计算引擎' },
    { track: 'biz_expert', desc: '对齐指标口径' },
    { track: 'general', desc: '数据质量可迁移' },
  ],
};
const MATCH = {
  skills: [
    { name: 'Hive', level: 'gap', evidence: [] },
    { name: 'Spark', level: 'partial', evidence: [] },
    { name: '沟通', level: 'mastered', evidence: [] },
  ],
};
const PLAN = { checklist: [{ text: '补一条指标口径笔记' }] };
const ZERO = { tokens_in: 0, tokens_cached: 0, tokens_out: 0 };

beforeEach(() => {
  setPrepCardDb(null);
  const repo = prepCardDb().repo;
  setBreakdownCards(repo);
  setMatchCards(repo);
  setBreakdownFlagReader(async () => ({
    feature_p1_1b_enabled: false,
    feature_p1_1d_enabled: false,
  }));
  setPrepReservations(new MemoryPrepReservationRepo());
  clearRateLimitMemory();
});
afterEach(() => {
  setMatchCards(null);
  setBreakdownCards(null);
  setBreakdownFlagReader(null);
  setPrepReservations(null);
  setPrepCardDb(null);
});

function arm(llm: MockLlm): GatewayRequest[] {
  const reqs: GatewayRequest[] = [];
  llm.chat = async (req) => {
    reqs.push(req);
    llm.lastReq = req;
    llm.calls += 1;
    const content =
      req.scene === 'job_match'
        ? JSON.stringify(MATCH)
        : req.scene === 'job_plan'
          ? JSON.stringify(PLAN)
          : JSON.stringify(BREAKDOWN);
    return { content, model: 'grok-4.3', attempts: 1, usage: { ...ZERO }, cost_usd: 0 };
  };
  return reqs;
}

function joined(reqs: GatewayRequest[]): string {
  return reqs.map((req) => req.messages.map((message) => message.content).join('\n')).join('\n');
}

function used(): number {
  return st.repo.usage.get(`${UID}:${DAY}`)?.find((row) => row.key === 'jobprep_daily')?.used ?? 0;
}

function resume(over: Partial<PrepFile> = {}): string {
  const id = crypto.randomUUID();
  prepCardDb().files.set(id, {
    id,
    userId: UID,
    purpose: 'resume',
    parseStatus: 'done',
    redactStatus: 'ok',
    redactFailReason: null,
    extractedText: null,
    snapshot: CLEAN,
    deleted: false,
    ...over,
  });
  return id;
}

function postCard(body: Record<string, unknown>) {
  return call(postCards, 'POST', { body });
}

function guardLogs() {
  const lines: string[] = [];
  const spy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    lines.push(args.map((part) => (typeof part === 'string' ? part : String(part))).join(' '));
  });
  return {
    hits: () => lines.filter((line) => line.includes('resume_redact_guard_hit')),
    stop: () => spy.mockRestore(),
  };
}

function missesSecrets(text: string, secrets: readonly string[]) {
  for (const secret of secrets) expect(text, secret).not.toContain(secret);
}

function breakdown(id: string) {
  return call(postBreakdown, 'POST', {
    path: `/api/v1/job-cards/${id}/breakdown`,
    params: { jobCardId: id },
  });
}

async function seed(over: {
  resume_snapshot?: string | null;
  redact_status?: CardRedactStatus;
  redact_fail_reason?: CardRedactFailReason;
  self_intro?: string | null;
  jd_text?: string;
}) {
  return prepCardDb().repo.create({
    user_id: UID,
    title: '数据开发',
    jd_text: over.jd_text ?? JD,
    resume_file_id: crypto.randomUUID(),
    resume_snapshot: over.resume_snapshot ?? null,
    redact_status: over.redact_status,
    redact_fail_reason: over.redact_fail_reason,
    self_intro: over.self_intro,
  });
}

describe('岗位解析发送前兜底', () => {
  it('AC-09-32 / AC-G-16 兜底仍命中：不把简历文本交给模型，按无简历计 1 次', async () => {
    const leaked = `熟悉 Java 并发与 JVM。电话 ${PHONE}`;
    const created = await postCard({ jd_text: JD, resume_file_id: resume({ snapshot: leaked }) });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      redact_status: 'failed',
      redact_fail_reason: 'strong_rule_hit',
      has_resume: false,
      resume_file_id: null,
    });
    expect(JSON.stringify(created.body)).not.toContain(PHONE);
    expect(prepCardDb().repo.rows.get(created.body?.id as string)?.resume_snapshot).toBeNull();
    expect(used()).toBe(0);
    const row = await seed({ resume_snapshot: leaked, redact_status: 'ok' });
    const reqs = arm(st.llm);
    const res = await breakdown(row.id);
    expect(res.status).toBe(202);
    expect(res.body?.match_basis).toBe('none');
    expect(used()).toBe(1);
    const text = joined(reqs);
    expect(text).not.toContain(PHONE);
    expect(text).not.toContain('熟悉 Java');
    expect(text).not.toContain('<resume');
    expect(JSON.stringify(st.repo.events)).not.toContain(PHONE);
  });

  it('AC-G-17 上传时已失败（无快照）同样按无简历计 1 次，模型看不到原文', async () => {
    const created = await postCard({
      jd_text: `${JD} 联系 ${PHONE}`,
      resume_file_id: resume({
        snapshot: `电话 ${PHONE}`,
        redactStatus: 'failed',
        redactFailReason: 'timeout',
      }),
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      redact_status: 'failed',
      redact_fail_reason: 'timeout',
      has_resume: false,
    });
    expect(prepCardDb().repo.rows.get(created.body?.id as string)?.resume_snapshot).toBeNull();
    const reqs = arm(st.llm);
    const res = await breakdown(created.body?.id as string);
    expect(res.status).toBe(202);
    expect(res.body?.match_basis).toBe('none');
    expect(used()).toBe(1);
    const text = joined(reqs);
    expect(text).toContain('[手机]');
    expect(text).not.toContain(PHONE);
    expect(text).not.toContain('<resume');
    expect(JSON.stringify(st.repo.events)).not.toContain(PHONE);
  });

  it('J6 JD 少于 50 字是 400 VALIDATION_ERROR，details.field=jd_text，不调用模型', async () => {
    const before = st.llm.calls;
    const short = await postCard({ jd_text: '短' });
    expect(st.llm.calls).toBe(before);
    expect(short).toMatchObject({
      status: 400,
      body: { code: 'VALIDATION_ERROR', details: { field: 'jd_text' } },
    });
  });

  it('J6 JD 超过 20000 字是 400 VALIDATION_ERROR，details 为 jd_text 与 max_length，不调用模型', async () => {
    const before = st.llm.calls;
    const long = await postCard({ jd_text: '岗'.repeat(20_001) });
    expect(st.llm.calls).toBe(before);
    expect(long).toMatchObject({
      status: 400,
      body: {
        code: 'VALIDATION_ERROR',
        details: { field: 'jd_text', reason: expect.stringMatching(/max_length/) },
      },
    });
  });

  it('J6 自我介绍超过 500 字是 400 VALIDATION_ERROR，details 为 self_intro 与 max_length，不调用模型', async () => {
    const before = st.llm.calls;
    const self = await postCard({ jd_text: JD, self_intro: '字'.repeat(501) });
    expect(st.llm.calls).toBe(before);
    expect(self).toMatchObject({
      status: 400,
      body: {
        code: 'VALIDATION_ERROR',
        details: { field: 'self_intro', reason: expect.stringMatching(/max_length/) },
      },
    });
  });

  it('扫描件仍是 422，正文里的手机号也不改走 J14，不调用模型', async () => {
    const before = st.llm.calls;
    const res = await postCard({
      jd_text: JD,
      resume_file_id: resume({
        snapshot: `电话 ${PHONE}`,
        redactStatus: 'failed',
        parseStatus: 'scanned_pdf',
      }),
    });
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ code: 'SCANNED_PDF' });
    expect(st.llm.calls).toBe(before);
    expect(JSON.stringify(res.body)).not.toContain(PHONE);
    expect(used()).toBe(0);
  });

  it('脱敏进行中是 409，不按 J14 计次，不调用模型', async () => {
    const before = st.llm.calls;
    const pending = await postCard({
      jd_text: JD,
      resume_file_id: resume({ redactStatus: 'pending', snapshot: null }),
    });
    expect(pending).toMatchObject({
      status: 409,
      body: { code: 'STATE_CONFLICT', details: { reason: 'redacting' } },
    });
    expect(used()).toBe(0);
    const row = await seed({ redact_status: null, resume_snapshot: null });
    await prepCardDb().repo.applyBreakdown(UID, row.id, {
      step_status: { breakdown: 'ok', match: 'ok', plan: 'ok' },
      breakdown_json: { summary: '一句', skills: SKILLS },
    });
    await setMatchRedact(row.id, 'pending');
    const match = await call(postMatch, 'POST', {
      path: `/api/v1/job-cards/${row.id}/match`,
      params: { jobCardId: row.id },
    });
    expect(match).toMatchObject({
      status: 409,
      body: { code: 'STATE_CONFLICT', details: { reason: 'redacting' } },
    });
    expect(st.llm.calls).toBe(before);
    expect(used()).toBe(0);
  });

  it('干净简历仍按简历分析，JD 里的手机号只替换不拒绝', async () => {
    const created = await postCard({
      jd_text: `${JD} 联系 ${PHONE}`,
      self_intro: '负责过排期',
      resume_file_id: resume(),
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ has_resume: true, redact_status: 'ok' });
    const reqs = arm(st.llm);
    const res = await breakdown(created.body?.id as string);
    expect(res.status).toBe(202);
    expect(res.body?.match_basis).toBe('resume');
    expect(used()).toBe(1);
    const text = joined(reqs);
    expect(text).toContain(CLEAN);
    expect(text).toContain('[手机]');
    expect(text).not.toContain(PHONE);
    expect(JSON.stringify(st.repo.events)).not.toContain(PHONE);
  });

  it('AC-09-27 AC-09-32 redact failed 与 residual 命中都是 count 1、analyzeAs 为 no-resume，载荷没有简历原文', async () => {
    const failedText = '失败简历原文标记句。熟悉 Hive 九年。';
    const leakedText = `残留简历原文标记句。电话 ${PHONE}`;
    const cases = [
      {
        snapshot: failedText,
        redact_status: 'failed' as const,
        redact_fail_reason: 'model_error' as const,
      },
      { snapshot: leakedText, redact_status: 'ok' as const, redact_fail_reason: null },
    ];
    const reqs = arm(st.llm);
    for (const item of cases) {
      const row = await seed({
        resume_snapshot: item.snapshot,
        redact_status: item.redact_status,
        redact_fail_reason: item.redact_fail_reason,
      });
      const from = reqs.length;
      const before = used();
      const res = await breakdown(row.id);
      expect(res.status).toBe(202);
      expect(res.body?.match_basis).not.toBe('resume');
      expect(used()).toBe(before + 1);
      const text = joined(reqs.slice(from));
      expect(text).not.toContain(item.snapshot);
      expect(text).not.toContain(PHONE);
      expect(text).not.toContain('<resume');
    }
  });

  it('兜底命中的解析路由写 resume_redact_guard_hit，日志不含简历、JD 和自述', async () => {
    const resumeText = `熟悉 Java 并发与 JVM。电话 ${PHONE}`;
    const jdText = `${JD}虚构湖仓口径说明`;
    const selfText = '负责过排期协调';
    const secrets = [resumeText, jdText, selfText, PHONE, '熟悉 Java', '虚构湖仓', '排期协调'];
    const row = await seed({
      resume_snapshot: resumeText,
      redact_status: 'ok',
      jd_text: jdText,
      self_intro: selfText,
    });
    arm(st.llm);
    const cap = guardLogs();
    try {
      const res = await breakdown(row.id);
      expect(res.status).toBe(202);
      const hits = cap.hits();
      expect(hits).toHaveLength(1);
      expect(hits[0]).toBe(
        JSON.stringify({
          name: 'resume_redact_guard_hit',
          code: 'RESUME_REDACT_FAILED',
          reason: 'residual',
          job_card_id: row.id,
        }),
      );
      missesSecrets(hits[0] ?? '', secrets);
      expect(st.repo.events.map((event) => event.name)).not.toContain('resume_redact_guard_hit');
      expect(JSON.stringify(st.repo.events)).not.toContain(PHONE);
    } finally {
      cap.stop();
    }
  });

  it('简历干净时不记 resume_redact_guard_hit', async () => {
    const cap = guardLogs();
    try {
      const created = await postCard({
        jd_text: `${JD} 联系 ${PHONE}`,
        self_intro: '负责过排期',
        resume_file_id: resume(),
      });
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({ has_resume: true, redact_status: 'ok' });
      arm(st.llm);
      const res = await breakdown(created.body?.id as string);
      expect(res.status).toBe(202);
      expect(res.body?.match_basis).toBe('resume');
      expect(cap.hits()).toEqual([]);
    } finally {
      cap.stop();
    }
  });

  it('建卡因残留丢掉简历时记一条 residual，响应仍是 201', async () => {
    const resumeText = `熟悉 Java 并发与 JVM。电话 ${PHONE}`;
    const jdText = `${JD}虚构岗位职责句`;
    const selfText = '自述不该进日志';
    const cap = guardLogs();
    try {
      const created = await postCard({
        jd_text: jdText,
        self_intro: selfText,
        resume_file_id: resume({ snapshot: resumeText }),
      });
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({
        redact_status: 'failed',
        redact_fail_reason: 'strong_rule_hit',
        has_resume: false,
        resume_file_id: null,
      });
      const hits = cap.hits();
      expect(hits).toHaveLength(1);
      expect(hits[0]).toBe(
        JSON.stringify({
          name: 'resume_redact_guard_hit',
          code: 'RESUME_REDACT_FAILED',
          reason: 'residual',
        }),
      );
      missesSecrets(hits[0] ?? '', [resumeText, jdText, selfText, PHONE, '熟悉 Java', '虚构岗位']);
    } finally {
      cap.stop();
    }
  });

  it('改卡因残留丢掉简历时记一条，带 job_card_id，响应仍去掉简历', async () => {
    const created = await postCard({ jd_text: JD, resume_file_id: resume() });
    expect(created.status).toBe(201);
    const id = created.body?.id as string;
    const resumeText = `改卡残留简历。电话 ${PHONE}`;
    const cap = guardLogs();
    try {
      const patched = await call(patchCard, 'PATCH', {
        path: `/api/v1/job-cards/${id}`,
        params: { jobCardId: id },
        body: { resume_file_id: resume({ snapshot: resumeText }) },
      });
      expect(patched.status).toBe(200);
      expect(patched.body).toMatchObject({
        redact_status: 'failed',
        redact_fail_reason: 'strong_rule_hit',
        has_resume: false,
        resume_file_id: null,
      });
      const hits = cap.hits();
      expect(hits).toHaveLength(1);
      expect(hits[0]).toBe(
        JSON.stringify({
          name: 'resume_redact_guard_hit',
          code: 'RESUME_REDACT_FAILED',
          reason: 'residual',
          job_card_id: id,
        }),
      );
      missesSecrets(hits[0] ?? '', [resumeText, PHONE, '改卡残留']);
    } finally {
      cap.stop();
    }
  });

  it('上传已失败记 timeout 一条，快照被丢掉后解析不再记', async () => {
    const resumeText = '失败简历没有手机号。熟悉 Hive 九年。';
    const selfText = '自述原文不进日志';
    const cap = guardLogs();
    try {
      const created = await postCard({
        jd_text: JD,
        self_intro: selfText,
        resume_file_id: resume({
          snapshot: resumeText,
          redactStatus: 'failed',
          redactFailReason: 'timeout',
        }),
      });
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({
        redact_status: 'failed',
        redact_fail_reason: 'timeout',
        has_resume: false,
      });
      const hits = cap.hits();
      expect(hits).toHaveLength(1);
      expect(hits[0]).toBe(
        JSON.stringify({
          name: 'resume_redact_guard_hit',
          code: 'RESUME_REDACT_FAILED',
          reason: 'timeout',
        }),
      );
      missesSecrets(hits[0] ?? '', [resumeText, selfText, JD, '熟悉 Hive']);
      arm(st.llm);
      const res = await breakdown(created.body?.id as string);
      expect(res.status).toBe(202);
      expect(cap.hits()).toHaveLength(1);
    } finally {
      cap.stop();
    }
  });

  it('上传已失败且原因是 strong_rule_hit 时日志记 strong_rule_hit', async () => {
    const resumeText = '规则命中的失败快照。熟悉 Spark。';
    const cap = guardLogs();
    try {
      const created = await postCard({
        jd_text: JD,
        resume_file_id: resume({
          snapshot: resumeText,
          redactStatus: 'failed',
          redactFailReason: 'strong_rule_hit',
        }),
      });
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({
        redact_status: 'failed',
        redact_fail_reason: 'strong_rule_hit',
      });
      const hits = cap.hits();
      expect(hits).toHaveLength(1);
      expect(hits[0]).toBe(
        JSON.stringify({
          name: 'resume_redact_guard_hit',
          code: 'RESUME_REDACT_FAILED',
          reason: 'strong_rule_hit',
        }),
      );
      missesSecrets(hits[0] ?? '', [resumeText, '熟悉 Spark']);
    } finally {
      cap.stop();
    }
  });

  it('同一个 scope 只记一条，换一个 scope 再记一条', () => {
    const cap = guardLogs();
    try {
      const first = {};
      const second = {};
      logResumeRedactGuardHit('residual', { scope: first });
      logResumeRedactGuardHit('timeout', { scope: first });
      logResumeRedactGuardHit('strong_rule_hit', { scope: second });
      const hits = cap.hits();
      expect(hits).toHaveLength(2);
      expect(JSON.parse(hits[0] ?? '{}')).toMatchObject({ reason: 'residual' });
      expect(JSON.parse(hits[1] ?? '{}')).toMatchObject({ reason: 'strong_rule_hit' });
    } finally {
      cap.stop();
    }
  });
});
