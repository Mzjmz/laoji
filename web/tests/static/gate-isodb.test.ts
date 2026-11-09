import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO = path.resolve(__dirname, '../../..');
const SCRIPT = path.join(REPO, 'scripts/local/gate-isodb.ps1');
const SHARED = ['3000', '3100', '55321', '55322', '55324', '54329', '5432'];

describe('gate isolated db', () => {
  it('门禁脚本使用独立项目并且只按项目 id 无备份停止', () => {
    const src = fs.readFileSync(SCRIPT, 'utf8');
    for (const port of SHARED) {
      expect(src).not.toMatch(new RegExp(`(?<![0-9])${port}(?![0-9])`));
    }
    expect(src.toLowerCase()).not.toContain('laoji');
    expect(src).not.toMatch(/\bnpx\b/);
    expect(src).not.toContain('--all');
    expect(src).not.toMatch(/\$ErrorActionPreference\s*=\s*'Stop'/);
    expect(src).toContain('56100');
    expect(src).toContain('56999');
    expect(src).toContain('.env.gate');
    expect(src).toContain('inbucket');
    expect(src).toContain('enabled = true');
    expect(src).not.toContain('enabled = false');
    expect(src).toContain('GATE_DB_CONTAINER');
    expect(src).toContain('MAILPIT_URL');
    expect(src).toContain('DB_PORT');
    expect(src).toContain('/api/v1/info');
    expect(src).toContain(
      'D:\\developSoftware\\nodeJs24\\node_cache\\_npx\\91eb58246759989d\\node_modules\\supabase\\dist\\supabase.js',
    );
    expect(src).toContain("'gate-' + $Name");
    expect(src.match(/'stop'/g)).toEqual(["'stop'"]);
    expect(src.match(/--no-backup/g)).toEqual(['--no-backup']);
    expect(src).toMatch(/'stop',\s*'--project-id',\s*\$projectId,\s*'--no-backup'/);
    const doc = fs.readFileSync(path.join(REPO, 'docs/dev/local-trial.md'), 'utf8');
    expect(doc).toContain('gate-isodb.ps1');
    expect(doc).toContain('stop --no-backup');
    const command = `$e=$null; $t=$null; [void][System.Management.Automation.Language.Parser]::ParseFile('${SCRIPT.replaceAll("'", "''")}', [ref]$t, [ref]$e); if ($e) { exit 1 }`;
    const parsed = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command],
      { encoding: 'utf8', windowsHide: true },
    );
    expect(parsed.status).toBe(0);
  });
});
