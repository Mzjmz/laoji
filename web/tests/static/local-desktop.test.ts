import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const LOCAL = path.resolve(__dirname, '../../../scripts/local');
const INSTALL = path.join(LOCAL, 'install-desktop-shortcuts.ps1');
const TRIAL = path.join(LOCAL, 'laoji-trial.ps1');
const MAIL = path.join(LOCAL, 'open-mailpit.ps1');

function ps(args: string[], extra: Record<string, string> = {}) {
  return spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...args], {
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, ...extra },
  });
}

function parseOk(file: string) {
  const command = `$e=$null; $t=$null; [void][System.Management.Automation.Language.Parser]::ParseFile('${file.replaceAll("'", "''")}', [ref]$t, [ref]$e); if ($e) { exit 1 }`;
  return ps(['-Command', command]).status === 0;
}

describe('desktop trial shortcuts', () => {
  it('只在工作区临时目录创建两个 D: 脚本的隐藏快捷方式', () => {
    const launcher = fs.readFileSync(TRIAL, 'utf8');
    expect(launcher).toContain('npx supabase start');
    expect(launcher).toContain('D:\\codeSpace\\BigModel\\laoji\\wt\\S-CFG');
    expect(launcher).toContain('--bridge');
    expect(launcher).toContain('http://127.0.0.1:3001/login');
    expect(launcher).not.toMatch(
      /db reset|volume rm|Stop-Process|taskkill|docker rm|supabase stop|:3100/i,
    );
    expect(fs.readFileSync(MAIL, 'utf8')).toContain('http://127.0.0.1:55324');
    expect(parseOk(TRIAL)).toBe(true);
    expect(parseOk(MAIL)).toBe(true);
    expect(parseOk(INSTALL)).toBe(true);
    const root = path.resolve(__dirname, '../..', 'test-results');
    fs.mkdirSync(root, { recursive: true });
    const dir = fs.mkdtempSync(path.join(root, 't81-07-lnk-'));
    const env = { LAOJI_SHORTCUT_TEST: '1' };
    const denied = ps(
      ['-File', INSTALL, '-Target', 'C:\\Users\\pc\\AppData\\Local\\Temp\\t81-07-deny'],
      env,
    );
    expect(denied.status).not.toBe(0);
    expect(fs.existsSync('C:\\Users\\pc\\AppData\\Local\\Temp\\t81-07-deny')).toBe(false);
    expect(ps(['-File', INSTALL, '-Target', dir, '-WhatIf'], env).status).toBe(0);
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(ps(['-File', INSTALL, '-Target', dir], env).status).toBe(0);
    const names = fs.readdirSync(dir).sort();
    expect(names).toEqual(['老己-收验证码.lnk', '老己.lnk']);
    const read = ps([
      '-Command',
      `$s=New-Object -ComObject WScript.Shell; Get-ChildItem -LiteralPath '${dir.replaceAll("'", "''")}' -Filter *.lnk | ForEach-Object { $sc=$s.CreateShortcut($_.FullName); Write-Output ($sc.Arguments) }`,
    ]);
    expect(read.status).toBe(0);
    const args = read.stdout.split(/\r?\n/).filter((line) => line.includes('-File'));
    expect(args).toHaveLength(2);
    for (const line of args) {
      expect(line).toContain('-WindowStyle Hidden');
      expect(line).toContain('-ExecutionPolicy Bypass');
      expect(line).toContain('-File');
      expect(line).toMatch(
        /D:\\codeSpace\\BigModel\\laoji\\(?:wt\\)?[^\\]+\\scripts\\local\\(laoji-trial|open-mailpit)\.ps1/,
      );
      expect(line.match(/-File/g)).toHaveLength(1);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
