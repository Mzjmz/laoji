import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { handleUpload, type PipelineDeps } from '@/server/resume/upload-pipeline';
import { handleDeleteFile } from '@/server/resume/delete-file';
import { sweepStaleRedactPending } from '@/server/resume/cleanup';
import { makeLogger } from '@/server/resume/safe-log';
import { makeFakes } from './fakes';

const sample = fs.readFileSync(
  path.resolve(__dirname, '../../fixtures/resume/resume-redact-sample.md'),
  'utf8',
);
const enc = (s: string) => new TextEncoder().encode(s);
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
const up = (purpose: 'resume' | 'entry' = 'resume', filename = 'cv.md', body = enc(sample)) => ({
  userId: 'u1',
  requestId: 'r1',
  purpose,
  filename,
  body,
});

describe('BE-6 DELETE /files/{id} 与清理', () => {
  it('删简历调 resume_delete 并 204；再删 404；他人 404', async () => {
    const { f, deps } = setup();
    await handleUpload(deps, up());
    const id = [...f.rows.keys()][0];
    expect(await handleDeleteFile(deps, 'u2', id)).toMatchObject({ status: 404 });
    expect(await handleDeleteFile(deps, 'u1', id)).toEqual({ status: 204 });
    expect(f.rows.get(id)).toMatchObject({ resume_text_redacted: null });
    expect(await handleDeleteFile(deps, 'u1', id)).toMatchObject({ status: 404 });
    expect(await handleDeleteFile(deps, 'u1', 'bad')).toMatchObject({ status: 404 });
  });
  it('cron：pending>30s ⇒ failed/timeout、删文件、补埋点', async () => {
    const { f, deps } = setup();
    const row = await f.repo.insertUploadFile({
      user_id: 'u1',
      purpose: 'resume',
      filename: 'a.md',
      mime: 'text/markdown',
      size: 1,
      storage_key: 'kx',
      parse_status: 'done',
      extracted_text: '原文',
      extracted_text_len: 2,
      resume_text_redacted: null,
      redact_status: 'pending',
      redacted_count: 0,
      parse_fail_reason: null,
      redact_fail_reason: null,
      file_deleted_at: null,
      resume_deleted_at: null,
      delete_attempts: 0,
    });
    f.objects.set('kx', enc('x'));
    expect(await sweepStaleRedactPending(deps, new Date(Date.now() + 31_000))).toBe(1);
    expect(f.rows.get(row.id)).toMatchObject({
      redact_status: 'failed',
      redact_fail_reason: 'timeout',
      extracted_text: null,
    });
    expect(f.objects.size).toBe(0);
    expect(f.events[0].props.result).toBe('failed');
  });
});
