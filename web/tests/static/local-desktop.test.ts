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
    expect(launcher).toContain("Invoke-NpxOrFail -Exe $sb -ArgLine 'start' -TimeoutSec 180 -Dir $cli");
    expect(launcher).not.toContain('npx supabase');
    expect(launcher).toContain("$SupabaseCliVersion = '3.0.0'");
    expect(launcher).toContain('D:\\codeSpace\\BigModel\\laoji\\wt\\S-CFG');
    expect(launcher).toContain('--bridge');
    expect(launcher).toContain('http://127.0.0.1:3001/login');
    expect(launcher).not.toMatch(
      /db reset|volume rm|Stop-Process|docker rm|supabase stop|:3100/i,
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

const REPO = path.resolve(__dirname, '../../..');

describe('trial guide', () => {
  it('试用说明写明问答走 Grok Build，停止和快捷方式命令指向 trial 检出', () => {
    const doc = fs.readFileSync(path.join(REPO, 'docs/试用说明.md'), 'utf8');
    expect(doc).not.toContain('T81-06');
    expect(doc).not.toContain('还不能把问答接到 Grok Build');
    expect(doc).toContain('问答也跑一个 Grok Build 任务，可能要几分钟。');
    const root = 'D:\\codeSpace\\BigModel\\laoji\\trial\\scripts\\local\\';
    expect(doc).toContain(`node ${root}trial.mjs --stop`);
    const install = `${root}install-desktop-shortcuts.ps1`;
    expect(doc.split(install).length - 1).toBe(2);
    expect(doc).toContain(`${install} -WhatIf`);
    expect(doc).toMatch(new RegExp(`${install.replaceAll('\\', '\\\\')}\\r?\\n`));
    expect(doc).not.toContain('D:\\codeSpace\\BigModel\\laoji\\app\\');
    expect(doc).toContain('少于 `BRIDGE_DEV_SLOTS`');
    expect(doc).toContain('grok.exe');
    expect(doc).toContain('web/.env.local');
    expect(doc).toContain('缺省 6');
    expect(doc).toContain('一直排队');
    expect(doc).toContain('登录被提示不在邀请名单');
    expect(doc).toContain('TRIAL_OWNER_EMAILS');
    expect(doc).toContain('--invite-list');
    expect(doc).toContain('上线 runbook 第 6 节');
    expect(doc).not.toMatch(/LLM_BRIDGE_TOKEN\s*=/);
    const trialJs = path.join(LOCAL, 'trial.mjs');
    for (const file of [INSTALL, TRIAL, MAIL, trialJs]) {
      expect(fs.readFileSync(file, 'utf8')).not.toContain('laoji\\trial');
    }
    expect(fs.readFileSync(INSTALL, 'utf8')).toContain('$PSScriptRoot');
    expect(fs.readFileSync(TRIAL, 'utf8')).toContain('$PSScriptRoot');
    expect(fs.readFileSync(trialJs, 'utf8')).toContain('fileURLToPath(import.meta.url)');
  });

  it('试用说明写明安装为应用，PWA 图标不启动服务', () => {
    const doc = fs.readFileSync(path.join(REPO, 'docs/试用说明.md'), 'utf8');
    expect(doc).toContain('桌面双击「老己」');
    expect(doc).toContain('## 安装为应用');
    expect(doc).toContain('先双击桌面上的「老己.lnk」');
    expect(doc).toContain('安装 老己');
    expect(doc).toContain('将此站点作为应用安装');
    expect(doc).toContain('没有地址栏');
    expect(doc).toContain('标题是「老己」');
    expect(doc).toContain('管理应用');
    expect(doc).toContain('不会启动服务');
    expect(doc).toContain('每次要用，先双击「老己.lnk」');
    expect(doc).toContain('Edge 安装应用时，不要勾选「创建桌面快捷方式」，桌面入口只用 老己.lnk。');
    expect(doc).not.toMatch(/开机自启|shell:startup|任务计划|注册表/);
  });

  it('local-trial 写明问答也走 bridge', () => {
    const doc = fs.readFileSync(path.join(REPO, 'docs/dev/local-trial.md'), 'utf8');
    expect(doc).not.toContain('T81-06');
    expect(doc).not.toContain('还不能把问答接到 Grok Build');
    expect(doc).not.toContain('把对话设为');
    expect(doc).toContain('问答和对话各跑一个 Grok Build 任务');
    expect(doc).toContain('kind 为 `qa` 或 `chat`');
    expect(doc).toContain('可能要几分钟');
    expect(doc).toContain('trial-owner');
    expect(doc).toContain('trial-invite');
    expect(doc).toContain('55322 直连');
  });
});
