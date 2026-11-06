// AC-09-31（PRD v2.7 F05/F09）：redact_status=ok 后原文件立即删除，库里只留 resume_text_redacted。
// 发模型的载荷只用这份脱敏文本。删除失败走已合并的 L11 告警（resume_file_delete_failed），
// 满 24h 由 sweepParseFailedOriginals 兜底。staging 真实存储不在本用例（AC-09-38）。
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MockLlm } from '@/server/kb/llm';
import { generateMatch, setMatchCards } from '@/server/prep/match-service';
import { MemoryJobCardRepo } from '@/server/prep/repo/memory';
import { sweepParseFailedOriginals } from '@/server/resume/cleanup';
import type { UploadFileRow } from '@/server/resume/ports';
import { makeLogger } from '@/server/resume/safe-log';
import { handleUpload, type PipelineDeps } from '@/server/resume/upload-pipeline';
import { memCtx, UID } from '../kb/helpers';
import { makeFakes } from './fakes';

const sample = fs.readFileSync(
  path.resolve(__dirname, '../../fixtures/resume/resume-redact-sample.md'),
  'utf8',
);
const enc = (s: string) => new TextEncoder().encode(s);
const JD = '岗'.repeat(50);
const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const RETAIN_MS = 24 * HOUR_MS;
const T0 = new Date('2026-10-27T00:00:00.000Z');
const SECRETS = ['13800138000', '138 0013 8000', 'zhangwei.dev@example.com', '310115199506121234'];

let k = 0;
function setup(o: { enabled?: boolean } & Partial<PipelineDeps> = {}) {
  const f = makeFakes(o);
  const deps: PipelineDeps = {
    repo: f.repo,
    storage: f.storage,
    parser: f.parser,
    log: makeLogger(f.sink),
    newKey: (u) => `${u}/k${++k}`,
    ...o,
  };
  return { f, deps };
}

function alerts(logs: string[], fileId: string) {
  return logs.filter((line) => {
    const event = JSON.parse(line) as { event?: string; upload_file_id?: string };
    return event.event === 'resume_file_delete_failed' && event.upload_file_id === fileId;
  });
}

const SKILLS = [
  { name: 'Hive', kind: 'hard' as const, weight: 40 },
  { name: 'Spark', kind: 'hard' as const, weight: 30 },
  { name: '沟通', kind: 'soft' as const, weight: 30 },
];

/** 脱敏文本作为 resume_snapshot 进入 generateMatch。scene 与正文取 MockLlm.lastReq。 */
async function modelTextOf(row: UploadFileRow): Promise<{ scene: string; text: string }> {
  const snapshot = row.resume_text_redacted;
  if (!snapshot) throw new Error('missing snapshot');
  const llm = new MockLlm();
  const ctx = memCtx(undefined, UID, undefined, llm);
  const repo = new MemoryJobCardRepo(() => new Date('2026-10-28T02:00:00.000Z'));
  setMatchCards(repo);
  try {
    const card = await repo.create({
      user_id: UID,
      title: '数据开发',
      jd_text: JD,
      resume_file_id: row.id,
      resume_snapshot: snapshot,
      redact_status: row.redact_status === 'ok' ? 'ok' : 'failed',
    });
    await repo.applyBreakdown(UID, card.id, {
      step_status: { breakdown: 'ok', match: 'pending', plan: 'pending' },
      breakdown_json: { skills: SKILLS },
    });
    await generateMatch(ctx, card.id, { charge: false, requireReady: false });
    const req = llm.lastReq;
    if (!req) throw new Error('MockLlm.lastReq missing');
    return { scene: req.scene, text: req.messages.map((message) => message.content).join('\n') };
  } finally {
    setMatchCards(null);
  }
}

function assertOnlyRedacted(row: UploadFileRow, text: string) {
  expect(row.extracted_text).toBeNull();
  expect(row.resume_text_redacted).toEqual(expect.any(String));
  expect(row.resume_text_redacted).toContain('[手机]');
  expect(text).toContain(row.resume_text_redacted);
  expect(text).toContain('<resume');
  expect(text).not.toContain(sample);
  for (const secret of SECRETS) {
    expect(row.resume_text_redacted).not.toContain(secret);
    expect(text).not.toContain(secret);
  }
}

describe('AC-09-31 脱敏成功后删除原文件', () => {
  it('AC-09-31 redact_status=ok 后原文件已删除且 file_deleted_at 有值，库里只留 resume_text_redacted，模型请求只含脱敏文本', async () => {
    const { f, deps } = setup();
    const res = await handleUpload(deps, {
      userId: 'u1',
      requestId: 'r1',
      purpose: 'resume',
      filename: 'cv.md',
      body: enc(sample),
    });
    expect(res.status).toBe(201);
    if (res.status !== 201) throw new Error('upload');
    const row = res.body;
    expect(row).toMatchObject({
      redact_status: 'ok',
      parse_status: 'done',
      extracted_text: null,
      delete_attempts: 0,
    });
    expect(row.file_deleted_at).toEqual(expect.any(String));
    expect(f.objects.size).toBe(0);
    expect(f.rows.get(row.id)?.resume_text_redacted).toBe(row.resume_text_redacted);
    expect(alerts(f.logs, row.id)).toHaveLength(0);

    const { scene, text } = await modelTextOf(row);
    expect(scene).toBe('job_match');
    assertOnlyRedacted(row, text);

    const later = new Date(new Date(row.created_at).getTime() + RETAIN_MS);
    expect(await sweepParseFailedOriginals(deps, later)).toBe(0);
    expect(f.rows.get(row.id)?.resume_text_redacted).toBe(row.resume_text_redacted);
    expect(f.objects.size).toBe(0);
  });

  it('AC-09-31 删除失败记 L11 告警 resume_file_delete_failed，脱敏文本仍在，模型请求不含原文', async () => {
    const { f, deps } = setup();
    f.storage.remove = async () => {
      throw new Error('storage down');
    };
    const res = await handleUpload(deps, {
      userId: 'u1',
      requestId: 'r1',
      purpose: 'resume',
      filename: 'cv.md',
      body: enc(sample),
    });
    expect(res.status).toBe(201);
    if (res.status !== 201) throw new Error('upload');
    const row = res.body;
    expect(row).toMatchObject({
      redact_status: 'ok',
      extracted_text: null,
      file_deleted_at: null,
      delete_attempts: 1,
    });
    expect(f.objects.has(row.storage_key)).toBe(true);
    expect(alerts(f.logs, row.id)).toHaveLength(1);
    expect(f.logs.join('\n')).not.toContain(sample);
    for (const secret of SECRETS) expect(f.logs.join('\n')).not.toContain(secret);

    const { text } = await modelTextOf(row);
    assertOnlyRedacted(row, text);
    expect(f.objects.has(row.storage_key)).toBe(true);
  });
});

describe('AC-09-31 删除失败的 24h 清理', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('AC-09-31 删除失败未满 24h 原文件仍在，满 24h 由同一清理删掉且脱敏文本保留', async () => {
    const { f, deps } = setup();
    const realRemove = f.storage.remove.bind(f.storage);
    let failDelete = true;
    f.storage.remove = async (key) => {
      if (failDelete) throw new Error('storage down');
      await realRemove(key);
    };
    const res = await handleUpload(deps, {
      userId: 'u1',
      requestId: 'r1',
      purpose: 'resume',
      filename: 'cv.md',
      body: enc(sample),
    });
    expect(res.status).toBe(201);
    if (res.status !== 201) throw new Error('upload');
    const row = res.body;
    const redacted = row.resume_text_redacted;
    expect(row).toMatchObject({ redact_status: 'ok', file_deleted_at: null, delete_attempts: 1 });
    expect(alerts(f.logs, row.id)).toHaveLength(1);

    const early = new Date(T0.getTime() + 23 * HOUR_MS + 59 * MINUTE_MS);
    vi.setSystemTime(early);
    expect(await sweepParseFailedOriginals(deps, early)).toBe(0);
    expect(f.objects.has(row.storage_key)).toBe(true);
    expect(f.rows.get(row.id)).toMatchObject({
      file_deleted_at: null,
      delete_attempts: 1,
      resume_text_redacted: redacted,
      extracted_text: null,
    });

    failDelete = false;
    const at = new Date(T0.getTime() + RETAIN_MS);
    vi.setSystemTime(at);
    expect(await sweepParseFailedOriginals(deps, at)).toBe(1);
    expect(f.objects.has(row.storage_key)).toBe(false);
    expect(f.rows.get(row.id)).toMatchObject({
      redact_status: 'ok',
      file_deleted_at: at.toISOString(),
      delete_attempts: 1,
      extracted_text: null,
      resume_text_redacted: redacted,
    });
    expect(alerts(f.logs, row.id)).toHaveLength(1);
    const kept = f.rows.get(row.id);
    if (!kept) throw new Error('row');
    const { text } = await modelTextOf(kept);
    assertOnlyRedacted(kept, text);
    expect(await sweepParseFailedOriginals(deps, at)).toBe(0);
  });
});
