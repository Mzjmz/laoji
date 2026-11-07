/**
 * T62-04：回滚与恢复.md 的标题锚点。只读文件，不连库，不执行恢复。
 * T67-04：daily.yml 的 retention-days 与上线 runbook 第 2 节的保留天数必须相同。
 * 本任务不改 daily.yml。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../../..');
const DOC = path.join(ROOT, 'docs/ops/回滚与恢复.md');
const LAUNCH = path.join(ROOT, 'docs/ops/上线runbook.md');
const RUNBOOK = path.join(ROOT, 'docs/ops/runbook.md');
const DAILY = path.join(ROOT, '.github/workflows/daily.yml');

function read(file: string): string {
  return fs.readFileSync(file, 'utf8');
}

describe('回滚与恢复', () => {
  const doc = read(DOC);

  it('含 Promote、只前滚、db-backup、gpg -d、pg_restore、演练记录和暂不演练', () => {
    expect(doc).toContain('## 1. 应用回滚（Vercel Promote）');
    expect(doc).toContain('须老板批准');
    expect(doc).toContain('## 2. 迁移只前滚');
    expect(doc).toContain('禁止改已合并的迁移文件');
    expect(doc).toContain('## 3. 数据恢复（GitHub Artifact db-backup）');
    expect(doc).toContain('### 3.2 gpg -d');
    expect(doc).toContain('pg_restore --clean --if-exists -n public');
    expect(doc).toContain('BACKUP_PASSPHRASE');
    expect(doc).toContain('## 4. 演练记录模板');
    expect(doc).toContain('操作人：');
    expect(doc).toContain('耗时：');
    expect(doc).toContain('结果：未演练');
    expect(doc).toContain('staging 未开放前不执行演练，本文只备操作说明');
    expect(doc).toContain('docs/ops/上线runbook.md');
    expect(doc).toContain('docs/ops/runbook.md');
  });

  it('口令只出现名称，命令骨架不写赋值', () => {
    expect(doc).not.toMatch(/BACKUP_PASSPHRASE\s*=\s*\S+/);
    expect(doc).not.toMatch(/--passphrase\s+(?!"\$BACKUP_PASSPHRASE")\S+/);
  });

  it('上线 runbook 与日常 runbook 仍指向本文，并写明暂不演练', () => {
    const launch = read(LAUNCH);
    const daily = read(RUNBOOK);
    expect(launch).toContain('docs/ops/回滚与恢复.md');
    expect(launch).toContain('pg_restore --clean --if-exists -n public');
    expect(launch).toContain('staging 未开放前不执行演练');
    expect(daily).toContain('docs/ops/回滚与恢复.md');
    expect(daily).toContain('staging 未开放前不执行演练');
    expect(daily).toContain('第 1 节的 Promote');
  });

  it('db-backup 保留天数 daily.yml 与上线 runbook 都是 7 天', () => {
    // daily.yml upload-artifact 的 retention-days 是 7。上线 runbook 第 2 节同样写 7 天。不改 daily.yml。
    const ymlDays = /retention-days:\s*(\d+)/.exec(read(DAILY))?.[1];
    const runbookDays = /上传工件 `db-backup`，保留 (\d+) 天/.exec(read(LAUNCH))?.[1];
    expect(ymlDays).toBe('7');
    expect(runbookDays).toBe('7');
    expect(ymlDays).toBe(runbookDays);
  });
});
