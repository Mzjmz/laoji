// AC-09-33（PRD v2.7 F05/F09）：格式读不出的解析失败原文件最多留 24h，由每日清理删除。
// 删除失败累加 delete_attempts，并留下 L11 告警。只测 resume/cleanup.ts。
// 不覆盖 delete-cleanup.test.ts 的 30s pending 成功路径，也不覆盖 cron 路由。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as cleanup from '@/server/resume/cleanup';
import type { FileRepo, ParseFailReason, UploadFileRow } from '@/server/resume/ports';
import { makeLogger } from '@/server/resume/safe-log';
import { makeFakes } from './fakes';

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
/** 解析失败原文件最长保留 24 小时（AC-09-33 / F09）。 */
const RETAIN_MS = 24 * HOUR_MS;
const T0 = new Date('2026-10-27T00:00:00.000Z');

type Fakes = ReturnType<typeof makeFakes>;
type Sweep = typeof cleanup.sweepStaleRedactPending;

/**
 * DEFECT: cleanup.ts 只导出 sweepStaleRedactPending（脱敏 pending 超过 30s）。
 * 没有「解析失败 / 扫描件满 24h 删原文件」的清扫。不能改用 sweepStaleRedactPending：
 * 它不看 parse_status，23h59m「仍在」会假绿。
 */
function parseFailedSweep(): Sweep {
  const fn = (cleanup as { sweepParseFailedOriginals?: Sweep }).sweepParseFailedOriginals;
  expect(typeof fn, 'DEFECT: resume/cleanup.ts 未导出 sweepParseFailedOriginals').toBe('function');
  return fn as Sweep;
}

function depsOf(f: Fakes) {
  const repo = f.repo as FileRepo & {
    findParseFailedOriginals?: (cutoffIso: string, limit: number) => Promise<UploadFileRow[]>;
  };
  // 产品 FileRepo 尚无此查询。挂上是为了在清扫函数补上之后，断言能走到存储结果。
  repo.findParseFailedOriginals ??= async (cutoffIso, limit) =>
    [...f.rows.values()]
      .filter(
        (row) =>
          !row.file_deleted_at &&
          row.created_at <= cutoffIso &&
          (row.parse_status === 'failed' || row.parse_status === 'scanned_pdf'),
      )
      .slice(0, limit);
  return { repo, storage: f.storage, log: makeLogger(f.sink) };
}

async function seed(
  f: Fakes,
  key: string,
  over: Partial<Omit<UploadFileRow, 'id' | 'created_at'>> = {},
) {
  const row = await f.repo.insertUploadFile({
    user_id: 'u1',
    purpose: 'resume',
    filename: `${key}.md`,
    mime: 'text/markdown',
    size: 1,
    storage_key: key,
    parse_status: 'failed',
    extracted_text: null,
    extracted_text_len: null,
    resume_text_redacted: null,
    redact_status: null,
    redacted_count: 0,
    parse_fail_reason: 'corrupt',
    redact_fail_reason: null,
    file_deleted_at: null,
    resume_deleted_at: null,
    delete_attempts: 0,
    ...over,
  });
  f.objects.set(key, new TextEncoder().encode('x'));
  return row;
}

function l11Alerts(logs: string[], fileId: string) {
  return logs.filter((line) => {
    const event = JSON.parse(line) as { event?: string; upload_file_id?: string };
    return event.event === 'resume_file_delete_failed' && event.upload_file_id === fileId;
  });
}

describe('AC-09-33 解析失败原文件 24h 清理', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // DEFECT: 23h59m 仍应留着原文件。cleanup.ts 没有这条时间分支。
  it.fails('AC-09-33: 解析失败原文件在 23h59m 仍在', async () => {
    const f = makeFakes();
    const reasons: ParseFailReason[] = ['corrupt', 'unsupported', 'timeout'];
    const rows: UploadFileRow[] = [];
    for (const reason of reasons) {
      rows.push(await seed(f, reason, { parse_fail_reason: reason }));
    }
    rows.push(
      await seed(f, 'scanned', {
        parse_status: 'scanned_pdf',
        parse_fail_reason: 'scanned',
        filename: 'scanned.pdf',
        mime: 'application/pdf',
      }),
    );

    const at = new Date(T0.getTime() + 23 * HOUR_MS + 59 * MINUTE_MS);
    vi.setSystemTime(at);
    expect(await parseFailedSweep()(depsOf(f), at)).toBe(0);

    for (const row of rows) {
      expect(f.objects.has(row.storage_key)).toBe(true);
      expect(f.rows.get(row.id)).toMatchObject({
        file_deleted_at: null,
        delete_attempts: 0,
        redact_status: null,
      });
    }
    expect(l11Alerts(f.logs, rows[0].id)).toHaveLength(0);
  });

  // DEFECT: 满 24h 应由清理删掉原文件并写 file_deleted_at。该清扫不存在。
  it.fails('AC-09-33: 解析失败原文件满 24h 被清理', async () => {
    const f = makeFakes();
    const corrupt = await seed(f, 'corrupt', { parse_fail_reason: 'corrupt' });
    const unsupported = await seed(f, 'unsupported', { parse_fail_reason: 'unsupported' });
    const timeout = await seed(f, 'timeout', { parse_fail_reason: 'timeout' });
    const scanned = await seed(f, 'scanned', {
      parse_status: 'scanned_pdf',
      parse_fail_reason: 'scanned',
      filename: 'scanned.pdf',
      mime: 'application/pdf',
    });
    const entry = await seed(f, 'entry', { purpose: 'entry', parse_fail_reason: 'corrupt' });

    vi.setSystemTime(new Date(T0.getTime() + 23 * HOUR_MS + 59 * MINUTE_MS));
    const young = await seed(f, 'young', { parse_fail_reason: 'corrupt' });

    const at = new Date(T0.getTime() + RETAIN_MS);
    vi.setSystemTime(at);
    const due = [corrupt, unsupported, timeout, scanned, entry];
    expect(await parseFailedSweep()(depsOf(f), at)).toBe(due.length);

    for (const row of due) {
      expect(f.objects.has(row.storage_key)).toBe(false);
      expect(f.rows.get(row.id)).toMatchObject({
        file_deleted_at: at.toISOString(),
        parse_status: row.parse_status,
        parse_fail_reason: row.parse_fail_reason,
        redact_status: null,
        delete_attempts: 0,
      });
    }
    expect(f.objects.has('young')).toBe(true);
    expect(f.rows.get(young.id)?.file_deleted_at).toBeNull();
    expect(await parseFailedSweep()(depsOf(f), at)).toBe(0);
  });

  // DEFECT: 清扫时存储删除失败应 delete_attempts+1，并发 L11 告警（resume_file_delete_failed）。
  // 原文件留下。F09 另写「指数退避重试 3 次再告警」；cleanup.ts 没有重试分支，本用例按一次失败锁定。
  it.fails('AC-09-33: 清理删除失败时 delete_attempts+1 并记 L11 告警', async () => {
    const f = makeFakes();
    const row = await seed(f, 'stuck', { parse_fail_reason: 'corrupt' });
    f.storage.remove = async () => {
      throw new Error('storage down');
    };

    const at = new Date(T0.getTime() + RETAIN_MS);
    vi.setSystemTime(at);
    expect(await parseFailedSweep()(depsOf(f), at)).toBe(0);

    expect(f.objects.has('stuck')).toBe(true);
    expect(f.rows.get(row.id)).toMatchObject({
      file_deleted_at: null,
      delete_attempts: 1,
      parse_status: 'failed',
      redact_status: null,
    });
    expect(l11Alerts(f.logs, row.id)).toHaveLength(1);
  });
});
