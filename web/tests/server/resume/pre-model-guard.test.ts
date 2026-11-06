import { describe, expect, it } from 'vitest';
import { makeLogger } from '@/server/resume/safe-log';
import {
  guardResumeForModel,
  runGuardedAnalysis,
  type ModelPayload,
} from '@/server/resume/pre-model-guard';

const jd = '岗'.repeat(50);
const phone = '13812345678';
const clean = '熟悉 Java 并发与 JVM 调优，做过容量规划';

function callsOf() {
  const calls: ModelPayload[] = [];
  const logs: string[] = [];
  const model = (payload: ModelPayload) => {
    calls.push(payload);
  };
  return { calls, logs, log: makeLogger((line) => logs.push(line)), model };
}

describe('岗位解析发送前兜底', () => {
  it('AC-09-32 / AC-G-16 兜底仍命中：不把简历文本交给模型，按无简历计 1 次', async () => {
    const { calls, logs, log, model } = callsOf();
    const got = await runGuardedAnalysis(
      {
        jdText: jd,
        selfIntro: null,
        resume: {
          snapshot: `熟悉 Java 并发与 JVM。电话 ${phone}`,
          redactStatus: 'ok',
          parseStatus: 'done',
        },
      },
      model,
      log,
    );
    expect(got).toMatchObject({
      ok: true,
      saved: true,
      analyzeAs: 'no-resume',
      redact_status: 'failed',
      count: 1,
      resumeText: null,
      dropped: true,
      reason: 'strong_rule_hit',
    });
    expect(calls).toEqual([
      { resumeText: null, jdText: jd, selfIntro: null, analyzeAs: 'no-resume' },
    ]);
    expect(JSON.stringify(calls)).not.toContain(phone);
    expect(logs.join('\n')).toContain('resume_redact_guard_hit');
    expect(logs.join('\n')).toContain('strong_rule_hit');
    expect(logs.join('\n')).not.toContain(phone);
    expect(logs.join('\n')).not.toContain('熟悉 Java');
  });

  it('AC-G-17 上传时已失败（无快照）同样按无简历计 1 次，模型看不到原文', async () => {
    const { calls, logs, log, model } = callsOf();
    const got = await runGuardedAnalysis(
      {
        jdText: `${jd} 联系 ${phone}`,
        resume: {
          snapshot: `电话 ${phone}`,
          redactStatus: 'failed',
          redactFailReason: 'timeout',
          parseStatus: 'done',
        },
      },
      model,
      log,
    );
    expect(got).toMatchObject({
      ok: true,
      saved: true,
      analyzeAs: 'no-resume',
      redact_status: 'failed',
      count: 1,
      resumeText: null,
      reason: 'timeout',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.resumeText).toBeNull();
    expect(calls[0]?.jdText).toContain('[手机]');
    expect(calls[0]?.jdText).not.toContain(phone);
    expect(JSON.stringify(calls)).not.toContain(phone);
    expect(logs.join('\n')).not.toContain(phone);
  });

  it('J6 非法输入仍是 422，不调用模型', async () => {
    const { calls, model } = callsOf();
    expect(await runGuardedAnalysis({ jdText: '太短' }, model)).toEqual({
      ok: false,
      status: 422,
      code: 'VALIDATION_ERROR',
      field: 'jd_text',
    });
    expect(guardResumeForModel({ jdText: '岗'.repeat(20_001) })).toMatchObject({
      ok: false,
      status: 422,
      code: 'VALIDATION_ERROR',
      field: 'jd_text',
    });
    expect(await runGuardedAnalysis({ jdText: jd, selfIntro: '字'.repeat(501) }, model)).toEqual({
      ok: false,
      status: 422,
      code: 'VALIDATION_ERROR',
      field: 'self_intro',
    });
    expect(calls).toEqual([]);
  });

  it('扫描件仍是 422，正文里的手机号也不改走 J14，不调用模型', async () => {
    const { calls, model } = callsOf();
    expect(
      await runGuardedAnalysis(
        {
          jdText: jd,
          resume: {
            snapshot: `电话 ${phone}`,
            redactStatus: 'failed',
            parseStatus: 'scanned_pdf',
            pageCount: 1,
            extractedText: 'x',
          },
        },
        model,
      ),
    ).toEqual({ ok: false, status: 422, code: 'SCANNED_PDF' });
    expect(
      guardResumeForModel({
        jdText: jd,
        resume: {
          parseStatus: 'done',
          pageCount: 2,
          extractedText: 'abc',
          redactStatus: 'ok',
          snapshot: clean,
        },
      }),
    ).toEqual({ ok: false, status: 422, code: 'SCANNED_PDF' });
    expect(calls).toEqual([]);
    expect(JSON.stringify(calls)).not.toContain(phone);
  });

  it('脱敏进行中是 409，不按 J14 计次，不调用模型', async () => {
    const { calls, model } = callsOf();
    expect(
      await runGuardedAnalysis(
        {
          jdText: jd,
          resume: { redactStatus: 'pending', parseStatus: 'done', snapshot: null },
        },
        model,
      ),
    ).toEqual({ ok: false, status: 409, code: 'STATE_CONFLICT', reason: 'redacting' });
    expect(calls).toEqual([]);
  });

  it('干净简历仍按简历分析，JD 里的手机号只替换不拒绝', async () => {
    const { calls, logs, log, model } = callsOf();
    const got = await runGuardedAnalysis(
      {
        jdText: `${jd} 联系 ${phone}`,
        selfIntro: '负责过排期',
        resume: { snapshot: clean, redactStatus: 'ok', parseStatus: 'done' },
      },
      model,
      log,
    );
    expect(got).toMatchObject({
      ok: true,
      analyzeAs: 'resume',
      redact_status: 'ok',
      count: 1,
      resumeText: clean,
      dropped: false,
    });
    expect(calls[0]?.resumeText).toBe(clean);
    expect(calls[0]?.jdText).toContain('[手机]');
    expect(calls[0]?.jdText).not.toContain(phone);
    expect(logs).toEqual([]);
  });

  it('AC-09-27 AC-09-32 redact failed 与 residual 命中都是 count 1、analyzeAs 为 no-resume，载荷没有简历原文', async () => {
    const failedText = '失败简历原文标记句。熟悉 Hive 九年。';
    const leakedText = `残留简历原文标记句。电话 ${phone}`;
    const cases = [
      {
        resume: {
          snapshot: failedText,
          redactStatus: 'failed' as const,
          redactFailReason: 'model_error' as const,
          parseStatus: 'done' as const,
        },
        reason: 'model_error',
        hidden: failedText,
      },
      {
        resume: {
          snapshot: leakedText,
          redactStatus: 'ok' as const,
          parseStatus: 'done' as const,
        },
        reason: 'strong_rule_hit',
        hidden: leakedText,
      },
    ];
    for (const item of cases) {
      const { calls, model } = callsOf();
      const got = await runGuardedAnalysis({ jdText: jd, resume: item.resume }, model);
      expect(got).toMatchObject({
        ok: true,
        saved: true,
        analyzeAs: 'no-resume',
        redact_status: 'failed',
        count: 1,
        resumeText: null,
        dropped: true,
        reason: item.reason,
      });
      expect(calls).toEqual([
        { resumeText: null, jdText: jd, selfIntro: null, analyzeAs: 'no-resume' },
      ]);
      expect(JSON.stringify(calls)).not.toContain(item.hidden);
      expect(JSON.stringify(calls)).not.toContain(phone);
    }
  });
});
