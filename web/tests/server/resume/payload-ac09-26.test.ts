import { describe, expect, it } from 'vitest';
import type { Ctx } from '@/server/kb/context';
import {
  ConfigProvider,
  InMemoryLogWriter,
  LLMGateway,
  MockProvider,
  StaticConfigSource,
  type GatewayRequest,
} from '@/server/llm';
import { analyzePrepResume } from '@/server/prep/resume';
import { matchPrepSkills } from '@/server/prep/match';
import { generatePrepQuestions } from '@/server/prep/questions';
import { makeLogger } from '@/server/resume/safe-log';
import { runGuardedAnalysis, type ModelPayload } from '@/server/resume/pre-model-guard';
import { handleUpload, type PipelineDeps } from '@/server/resume/upload-pipeline';
import { makeFakes } from './fakes';

const JD = '岗'.repeat(60);
const PLACEHOLDERS = ['[姓名]', '[手机]', '[邮箱]', '[证件号]', '[出生日期]', '[联系方式]'] as const;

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

/** 上传 → 发送前兜底 → 假网关。返回模型消息拼接文本。 */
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
  expect(res.body).toMatchObject({ redact_status: 'ok', parse_status: 'done', extracted_text: null });
  if (!snapshot) throw new Error('missing snapshot');

  const provider = new MockProvider({ reply: () => '{"ok":true}' });
  const gw = new LLMGateway({
    provider,
    config: new ConfigProvider(new StaticConfigSource({}), 0),
    log: new InMemoryLogWriter(),
    env: { APP_ENV: 'dev' },
    sleep: async () => {},
  });
  const ctx = {
    userId: 'u1',
    llm: { chat: (req: GatewayRequest) => gw.chat(req) },
  } as Ctx;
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
  expect(provider.calls.length).toBeGreaterThan(0);
  return {
    text: provider.calls.map((call) => call.messages.map((m) => m.content).join('\n')).join('\n'),
    scenes: provider.calls.map((call) => call.scene),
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
  it('AC-09-26 冒号标签样例经上传、兜底和 job_analyze 后，模型消息无十类原文且占位符齐全', async () => {
    const got = await modelText(COLON, (ctx, payload) =>
      analyzePrepResume(ctx, { jd_text: payload.jdText, resume_text: payload.resumeText ?? '' }),
    );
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
    const got = await modelText(TABLE, (ctx, payload) =>
      matchPrepSkills(ctx, { jd_text: payload.jdText, evidence: payload.resumeText ?? '' }),
    );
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
