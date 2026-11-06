import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '@/server/kb/context';
import { MockLlm } from '@/server/kb/llm';
import { clearRateLimitMemory } from '@/server/http/rate-limit';
import {
  generateBreakdown,
  setBreakdownCards,
  setBreakdownFlagReader,
} from '@/server/prep/breakdown';
import { generateMatch, setMatchCards } from '@/server/prep/match-service';
import { generatePrepQuestions } from '@/server/prep/questions';
import { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import { makeLogger } from '@/server/resume/safe-log';
import { runGuardedAnalysis, type ModelPayload } from '@/server/resume/pre-model-guard';
import { handleUpload, type PipelineDeps } from '@/server/resume/upload-pipeline';
import { memCtx, UID } from '../kb/helpers';
import { makeFakes } from './fakes';

const JD = '岗'.repeat(60);
const PLACEHOLDERS = [
  '[姓名]',
  '[手机]',
  '[邮箱]',
  '[证件号]',
  '[出生日期]',
  '[联系方式]',
] as const;
const RESUME_FILE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SKILLS = [
  { name: 'Hive', kind: 'hard' as const, weight: 40 },
  { name: 'Spark', kind: 'hard' as const, weight: 30 },
  { name: '沟通', kind: 'soft' as const, weight: 30 },
];

let key = 0;
function setup() {
  const f = makeFakes();
  const deps: PipelineDeps = {
    repo: f.repo,
    storage: f.storage,
    parser: f.parser,
    log: makeLogger(f.sink),
    newKey: (userId) => `${userId}/k${++key}`,
  };
  return deps;
}

function resetPrep() {
  clearRateLimitMemory();
  setBreakdownCards(null);
  setBreakdownFlagReader(null);
  setMatchCards(null);
}

function cards() {
  return new MemoryJobCardRepo(() => new Date('2026-10-28T02:00:00.000Z'));
}

/** 线上 job_analyze：脱敏快照作为 JD 进入 generateBreakdown（buildBreakdownRequest + 掩码）。 */
async function sendAnalyze(ctx: Ctx, payload: ModelPayload) {
  const repo = cards();
  setBreakdownCards(repo);
  setBreakdownFlagReader(async () => ({
    feature_p1_1b_enabled: false,
    feature_p1_1d_enabled: false,
  }));
  const card = await repo.create({
    user_id: ctx.userId,
    title: '数据开发',
    jd_text: payload.resumeText ?? payload.jdText,
  });
  await generateBreakdown(ctx, card.id);
}

/** 线上 job_match：脱敏快照作为 resume_snapshot 进入 generateMatch（fence + 掩码）。 */
async function sendMatch(ctx: Ctx, payload: ModelPayload) {
  const repo = cards();
  setMatchCards(repo);
  const card = await repo.create({
    user_id: ctx.userId,
    title: '数据开发',
    jd_text: payload.jdText,
    resume_file_id: RESUME_FILE,
    resume_snapshot: payload.resumeText ?? '',
    redact_status: 'ok',
  });
  await repo.applyBreakdown(ctx.userId, card.id, {
    step_status: { breakdown: 'ok', match: 'pending', plan: 'pending' },
    breakdown_json: { skills: SKILLS },
  });
  await generateMatch(ctx, card.id);
}

/** 上传 → 发送前兜底 → 线上入口。scene 取 MockLlm.lastReq。 */
async function modelText(
  resume: string,
  send: (ctx: Ctx, payload: ModelPayload) => Promise<unknown>,
): Promise<{ text: string; scenes: string[] }> {
  const res = await handleUpload(setup(), {
    userId: 'u1',
    requestId: 'r-ac0926',
    purpose: 'resume',
    filename: 'cv.md',
    body: new TextEncoder().encode(resume),
  });
  expect(res.status).toBe(201);
  if (res.status !== 201) throw new Error('upload failed');
  const snapshot = res.body.resume_text_redacted;
  expect(res.body).toMatchObject({
    redact_status: 'ok',
    parse_status: 'done',
    extracted_text: null,
  });
  if (!snapshot) throw new Error('missing snapshot');

  const llm = new MockLlm();
  const ctx = memCtx(undefined, UID, undefined, llm);
  const decision = await runGuardedAnalysis(
    {
      jdText: JD,
      selfIntro: '熟悉数仓建模',
      resume: { snapshot, redactStatus: 'ok', parseStatus: 'done' },
    },
    async (payload) => {
      expect(payload.resumeText).toBe(snapshot);
      await send(ctx, payload);
    },
  );
  expect(decision).toMatchObject({
    ok: true,
    analyzeAs: 'resume',
    redact_status: 'ok',
    dropped: false,
  });
  const req = llm.lastReq;
  if (!req) throw new Error('MockLlm.lastReq missing');
  return {
    text: req.messages.map((m) => m.content).join('\n'),
    scenes: [req.scene],
  };
}

function assertRedacted(text: string, secrets: string[], city: string, kept: string[]) {
  for (const secret of secrets) expect(text).not.toContain(secret);
  for (const ph of PLACEHOLDERS) expect(text).toContain(ph);
  expect(text).toContain(city);
  expect(text.split('[已移除]').length - 1).toBeGreaterThanOrEqual(2);
  expect(text).not.toContain('data:image');
  expect(text).not.toContain('PHOTO_BLOB');
  for (const item of kept) expect(text).toContain(item);
}

const COLON = `# 陈晓

## 个人信息
- 姓名：陈晓
- 手机：13900001111
- 邮箱：chenxiao.demo@example.com
- 身份证号：110101199003074012
- 现居地址：北京市朝阳区建国路88号院3号楼1201室
- 出生日期：1990-03-07
- 照片：![证件照](data:image/png;base64,PHOTO_BLOB_qx9f3a)
- 微信：cx_demo_wx1990
- 民族：回族
- 政治面貌：共青团员

## 工作经历
### 青岚数据有限公司（杭州市西湖区文三路478号）｜数据开发｜2018.07 – 2021.02
- 与同事李明共建离线数仓，仓库 https://github.com/qinglan-data/warehouse 。
`;

const TABLE = `| 姓名 | 林可 | 手机 | 13600006666 |
| 邮箱 | lin.table@example.com | 身份证号 | 110101199003074012 |
| 现居地址 | 上海市徐汇区肇嘉浜路100号 | 出生日期 | 1991-11-11 |
| 照片 | id-photo-linke-3a.png | 微信 | lk_table_wx |
| 民族 | 回族 | 政治面貌 | 共青团员 |

## 工作经历
同事赵启在青岚数据有限公司，办公地点杭州市西湖区文三路478号。
`;

const SPACED = `苏晚

个人信息
姓名    苏晚
手机    13700005555
邮箱    suwan.space@example.com
身份证号    320106199208194510
1992-08-19
南京市鼓楼区中山路18号
照片    id-photo-suwan-7c2.png
data:image/png;base64,PHOTO_BLOB_suwan7c
微信    sw_space_wx
民族    苗族
政治面貌    民盟

工作经历
同事周宁在青岚数据有限公司，办公在杭州市西湖区文三路478号，年份区间 2016-2020 保留。
`;

describe('AC-09-26 简历脱敏后的模型 payload', () => {
  beforeEach(resetPrep);
  afterEach(resetPrep);

  it('AC-09-26 冒号标签样例经上传、兜底和 job_analyze 后，模型消息无十类原文且占位符齐全', async () => {
    const got = await modelText(COLON, sendAnalyze);
    expect(got.scenes).toEqual(['job_analyze']);
    assertRedacted(
      got.text,
      [
        '陈晓',
        '13900001111',
        'chenxiao.demo@example.com',
        '110101199003074012',
        '建国路',
        '88号院',
        '1990-03-07',
        'PHOTO_BLOB_qx9f3a',
        'cx_demo_wx1990',
        '回族',
        '共青团员',
      ],
      '北京[详细地址]',
      ['李明', '文三路478号', 'https://github.com/qinglan-data/warehouse'],
    );
  });

  it('AC-09-26 表格配对样例发往 job_match 的 payload 同样只留占位符', async () => {
    const got = await modelText(TABLE, sendMatch);
    expect(got.scenes).toEqual(['job_match']);
    assertRedacted(
      got.text,
      [
        '林可',
        '13600006666',
        'lin.table@example.com',
        '110101199003074012',
        '肇嘉浜路',
        '1991-11-11',
        'id-photo-linke-3a.png',
        'lk_table_wx',
        '回族',
        '共青团员',
      ],
      '上海[详细地址]',
      ['赵启', '文三路478号'],
    );
  });

  it('AC-09-26 空格版面、无标签日期地址和照片不进入 job_questions 消息', async () => {
    const got = await modelText(SPACED, (ctx, payload) =>
      generatePrepQuestions(ctx, {
        jd_text: payload.jdText,
        resume_text: payload.resumeText ?? '',
      }),
    );
    expect(got.scenes).toEqual(['job_questions']);
    assertRedacted(
      got.text,
      [
        '苏晚',
        '13700005555',
        'suwan.space@example.com',
        '320106199208194510',
        '中山路',
        '1992-08-19',
        'id-photo-suwan-7c2.png',
        'PHOTO_BLOB_suwan7c',
        'sw_space_wx',
        '苗族',
        '民盟',
      ],
      '南京[详细地址]',
      ['周宁', '文三路478号', '2016-2020'],
    );
  });
});
