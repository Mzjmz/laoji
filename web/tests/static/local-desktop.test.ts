import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const LOCAL = path.resolve(__dirname, '../../../scripts/local');
const INSTALL = path.join(LOCAL, 'install-desktop-shortcuts.ps1');
const TRIAL = path.join(LOCAL, 'laoji-trial.ps1');
const MAIL = path.join(LOCAL, 'open-mailpit.ps1');

function ps(args: string[], extra: Record<string, string> = {}) {
  const env: NodeJS.ProcessEnv = { NODE_ENV: process.env.NODE_ENV };
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (key.startsWith('SUPABASE_') || key.startsWith('LAOJI_LAUNCH_')) continue;
    env[key] = value;
  }
  return spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...args], {
    encoding: 'utf8',
    windowsHide: true,
    env: { ...env, ...extra },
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
      `$s=New-Object -ComObject WScript.Shell; Get-ChildItem -LiteralPath '${dir.replaceAll("'", "''")}' -Filter *.lnk | ForEach-Object { $sc=$s.CreateShortcut($_.FullName); Write-Output ($_.Name + [char]9 + $sc.Arguments + [char]9 + $sc.IconLocation) }`,
    ]);
    expect(read.status).toBe(0);
    const rows = read.stdout.split(/\r?\n/).filter((line) => line.includes('-File'));
    expect(rows).toHaveLength(2);
    for (const line of rows) {
      const args = line.split('\t')[1] ?? '';
      expect(args).toContain('-WindowStyle Hidden');
      expect(args).toContain('-ExecutionPolicy Bypass');
      expect(args).toContain('-File');
      expect(args).toMatch(
        /D:\\codeSpace\\BigModel\\laoji\\(?:wt\\)?[^\\]+\\scripts\\local\\(laoji-trial|open-mailpit)\.ps1/,
      );
      expect(args.match(/-File/g)).toHaveLength(1);
    }
    const ico = path.join(LOCAL, 'laoji.ico');
    const trialRow = rows.find((line) => line.includes('laoji-trial.ps1'));
    const mailRow = rows.find((line) => line.includes('open-mailpit.ps1'));
    expect(trialRow).toBeTruthy();
    expect(mailRow).toBeTruthy();
    const trialParts = (trialRow ?? '').split('\t');
    const iconPath = (trialParts[trialParts.length - 1] ?? '').split(',')[0] ?? '';
    expect(iconPath.toLowerCase()).toBe(ico.toLowerCase());
    expect(fs.existsSync(iconPath)).toBe(true);
    const mailIcon = (mailRow ?? '').split('\t').pop() ?? '';
    expect(mailIcon.toLowerCase()).not.toContain('laoji.ico');
    fs.rmSync(dir, { recursive: true, force: true });
  }, 30000);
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

function chromiumAppId(spec: string) {
  const first = crypto.createHash('sha256').update(spec, 'utf8').digest();
  const second = crypto.createHash('sha256').update(first).digest();
  let id = '';
  for (let i = 0; i < 16; i += 1) {
    id += String.fromCharCode(97 + ((second[i] >> 4) & 15));
    id += String.fromCharCode(97 + (second[i] & 15));
  }
  return id;
}

function field(text: string, name: string) {
  const clean = text.replace(/\u0000/g, '');
  const line = clean
    .split(/\r?\n/)
    .map((item) => item.replace(/^\uFEFF/, ''))
    .find((item) => item.startsWith(`${name}: `));
  return line ? line.slice(name.length + 2).trim() : '';
}

function startStub(status: number) {
  const root = path.resolve(__dirname, '../..', 'test-results');
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'desk-02-stub-'));
  const portFile = path.join(dir, 'port.txt');
  const file = path.join(dir, 'stub.ps1');
  const quoted = portFile.replaceAll("'", "''");
  const body = `$l=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Parse('127.0.0.1'),0); $l.Start(); $port=([Net.IPEndPoint]$l.LocalEndpoint).Port; [IO.File]::WriteAllText('${quoted}',"$port",(New-Object Text.UTF8Encoding $false)); while($true){ $c=$l.AcceptTcpClient(); try { $s=$c.GetStream(); $b=New-Object byte[] 1024; $s.ReadTimeout=2000; try{[void]$s.Read($b,0,$b.Length)}catch{}; $t="HTTP/1.1 ${status} X\`r\`nContent-Length: 2\`r\`nConnection: close\`r\`n\`r\`nok"; $bs=[Text.Encoding]::ASCII.GetBytes($t); $s.Write($bs,0,$bs.Length); $s.Close() } catch {}; $c.Close() }`;
  fs.writeFileSync(file, body, 'utf8');
  const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file], { windowsHide: true, stdio: 'ignore' });
  return new Promise<{ port: number; stop: () => void }>((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (child.exitCode !== null) { clearInterval(timer); reject(new Error('stub exited')); return; }
      if (!fs.existsSync(portFile)) {
        if (Date.now() - started > 8000) { clearInterval(timer); child.kill(); reject(new Error('stub port')); }
        return;
      }
      const port = Number(fs.readFileSync(portFile, 'utf8').trim());
      if (!port) return;
      clearInterval(timer);
      resolve({ port, stop: () => { if (child.exitCode === null) child.kill(); fs.rmSync(dir, { recursive: true, force: true }); } });
    }, 100);
  });
}

describe('老己单图标启动', () => {
  const stack = 'D:\\codeSpace\\BigModel\\laoji\\tmp\\DESK-02\\temp\\stack-plan';
  const bridge = 'D:\\codeSpace\\BigModel\\laoji\\tmp\\DESK-02\\temp\\bridge-plan';
  const worker = 'D:\\codeSpace\\BigModel\\laoji\\tmp\\DESK-02\\temp\\worker-plan.mjs';
  const iso = (port: number | string, health: string) => ['-Port', String(port), '-HealthPort', health, '-Stack', stack, '-BridgeDir', bridge, '-Worker', worker];

  it('小己 ico 含 16、32、48、256，说明改成无地址栏窗口', () => {
    const buf = fs.readFileSync(path.join(LOCAL, 'laoji.ico'));
    expect(buf.readUInt16LE(0)).toBe(0);
    expect(buf.readUInt16LE(2)).toBe(1);
    expect(buf.readUInt16LE(4)).toBe(4);
    for (const [i, size] of [16, 32, 48, 256].entries()) {
      const offset = 6 + 16 * i;
      expect(buf[offset] === 0 ? 256 : buf[offset]).toBe(size);
      expect(buf[offset + 1] === 0 ? 256 : buf[offset + 1]).toBe(size);
      const blob = buf.readUInt32LE(offset + 12);
      expect(buf.subarray(blob, blob + 4).toString('hex')).toBe('89504e47');
    }
    const doc = fs.readFileSync(path.join(REPO, 'docs/试用说明.md'), 'utf8');
    for (const line of ['等它启动后会打开老己窗口（没有地址栏）', '可以恢复原来的图标和启动脚本', '关掉窗口不会停掉后台服务']) expect(doc).toContain(line);
    expect(doc).not.toContain('浏览器打开 http://127.0.0.1:3001/login');
    expect(doc).not.toContain('开机自启');
  });

  it('已在跑的探测位于 docker 之前，--app= 是主路径，标签只是兜底', () => {
    const text = fs.readFileSync(TRIAL, 'utf8');
    const callAt = text.indexOf('if (Test-LaojiPage $script:LoginUrl)');
    const dockerAt = text.indexOf('docker info');
    expect(callAt).toBeGreaterThan(-1);
    expect(dockerAt).toBeGreaterThan(callAt);
    expect(text).toContain('--app=');
    expect(text).toContain('--app-id=');
    expect(text).toContain('--profile-directory=');
    expect(text).toContain("if ($branch -eq 'tab') { Show-BrowserFront $openUrl | Out-Null }");
    expect(text).not.toMatch(/Start-Process\s+\$url\b/);
    expect(text).not.toMatch(/Show-BrowserFront \$url\b/);
    expect(text).toContain('http://127.0.0.1:3001/login');
    expect(text).toContain("Invoke-NpxOrFail -Exe $sb -ArgLine 'start' -TimeoutSec 180 -Dir $cli");
    const startAt = text.indexOf("Invoke-NpxOrFail -Exe $sb -ArgLine 'start' -TimeoutSec 180 -Dir $cli");
    const guardAt = text.lastIndexOf('if (-not $script:IsDefault) { Exit-IsolatedStackDown }', startAt);
    expect(guardAt).toBeGreaterThan(-1);
    expect(startAt - guardAt).toBeLessThan(180);
    expect(text).toContain('$PSScriptRoot');
    expect(text).not.toContain('laoji\\trial');
    expect(text).not.toMatch(/supabase stop|:3100/i);
  });

  it('print-plan 默认值与今天的试用栈一致，并且不探测', () => {
    const got = ps(['-File', TRIAL, '-PrintPlan']);
    expect(got.status).toBe(0);
    const out = got.stdout;
    expect(field(out, 'port')).toBe('3001');
    expect(field(out, 'health')).toBe('http://127.0.0.1:55321/auth/v1/health');
    expect(field(out, 'bridge')).toBe('D:\\codeSpace\\BigModel\\laoji\\wt\\bridge-trial');
    expect(field(out, 'worker')).toBe(
      'D:\\codeSpace\\BigModel\\laoji\\wt\\trial-worker-main\\tools\\bridge-worker\\worker.mjs',
    );
    expect(field(out, 'stack')).toBe('D:\\codeSpace\\BigModel\\laoji\\wt\\S-CFG');
    expect(field(out, 'supabase')).toBe('start');
    expect(['pwa', 'app', 'tab']).toContain(field(out, 'branch'));
    expect(field(out, 'app-id')).toBe(chromiumAppId('http://127.0.0.1:3001/'));
    expect(out).not.toContain('service: up');
    expect(out).not.toContain('service: down');
  });

  function expectProbe(out: string, port: string, health: string) {
    expect(field(out, 'port')).toBe(port);
    expect(field(out, 'health')).toBe(health);
    expect(field(out, 'bridge')).toBe(bridge);
    expect(field(out, 'worker')).toBe(worker);
    expect(field(out, 'stack')).toBe(stack);
    expect(field(out, 'supabase')).toBe('probe');
    expect(out).not.toContain('supabase: start');
    expect(out).not.toMatch(/supabase stop/i);
    expect(field(out, 'app-id')).toBe(chromiumAppId(`http://127.0.0.1:${port}/`));
  }

  it('print-plan 隔离栈只探测，环境变量可以覆盖端口、健康检查、bridge 和 worker', () => {
    const byParam = ps(['-File', TRIAL, '-PrintPlan', ...iso(56123, '3643')]);
    expect(byParam.status).toBe(0);
    expectProbe(byParam.stdout, '56123', 'http://127.0.0.1:3643/auth/v1/health');
    const byEnv = ps(['-File', TRIAL, '-PrintPlan'], {
      LAOJI_LAUNCH_PORT: '56124', LAOJI_LAUNCH_HEALTH_URL: 'http://127.0.0.1:36431/auth/v1/health',
      LAOJI_LAUNCH_STACK: stack, LAOJI_LAUNCH_BRIDGE: bridge, LAOJI_LAUNCH_WORKER: worker,
    });
    expect(byEnv.status).toBe(0);
    expectProbe(byEnv.stdout, '56124', 'http://127.0.0.1:36431/auth/v1/health');
  });

  it('dry-run 在临时端口区分服务已开、未开和没有 Edge，不启动栈', async () => {
    const up = await startStub(200);
    const missing = await startStub(404);
    try {
      const opened = ps(['-File', TRIAL, '-DryRun', ...iso(up.port, '36463')]);
      expect(opened.status).toBe(0);
      const branch = field(opened.stdout, 'branch');
      expect(['app', 'pwa']).toContain(branch);
      expect(opened.stdout).toContain('service: up');
      expect(field(opened.stdout, 'supabase')).toBe('probe');
      expect(opened.stdout).not.toContain('supabase: start');
      expect(opened.stdout).not.toContain('docker: fail');
      const window = field(opened.stdout, 'window');
      if (branch === 'app') expect(window).toContain(`--app=http://127.0.0.1:${up.port}/`);
      if (branch === 'pwa') expect(window).toContain('--app-id=');
      const hidden = ps(['-File', TRIAL, '-DryRun', ...iso(up.port, '36463')], { LAOJI_LAUNCH_EDGE: '0' });
      expect(hidden.status).toBe(0);
      expect(field(hidden.stdout, 'branch')).toBe('tab');
      expect(field(hidden.stdout, 'window')).toContain(`Start-Process http://127.0.0.1:${up.port}/`);
      expect(hidden.stdout).toContain('service: up');
      const client = ps(['-File', TRIAL, '-DryRun', ...iso(missing.port, '36466')]);
      expect(client.status).toBe(0);
      expect(client.stdout).toContain('service: up');
      expect(field(client.stdout, 'supabase')).toBe('probe');
    } finally { up.stop(); missing.stop(); }
    const closed = ps(['-File', TRIAL, '-DryRun', ...iso('36464', '36465')]);
    expect(closed.status).toBe(0);
    expect(closed.stdout).toContain('service: down');
    expect(field(closed.stdout, 'supabase')).toBe('probe');
    expect(closed.stdout).not.toContain('docker: fail');
    expect(closed.stdout).not.toContain('supabase: start');
  }, 30000);

  it('隔离栈没起来时用中文失败，不拉起数据库', () => {
    const root = path.resolve(__dirname, '../..', 'test-results');
    fs.mkdirSync(root, { recursive: true });
    const work = fs.mkdtempSync(path.join(root, 'desk-02-down-'));
    try {
      const log = path.join(work, 'trial-launch.log');
      const popup = path.join(work, 'popup.txt');
      const got = ps([
        '-File', TRIAL, '-Port', '36467', '-HealthPort', '36468',
        '-Stack', path.join(work, 'stack'), '-BridgeDir', path.join(work, 'bridge'),
        '-Worker', path.join(work, 'worker.mjs'),
      ], { LAOJI_TRIAL_LOG: log, LAOJI_TRIAL_POPUP_FILE: popup });
      expect(got.status).toBe(1);
      const logged = fs.readFileSync(log, 'utf8');
      expect(logged).toContain('隔离栈没有起来');
      expect(logged).toContain('不会拉起数据库');
      expect(logged).not.toMatch(/supabase stop/i);
      expect(`${got.stdout}\n${got.stderr}`).not.toContain('docker: fail');
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }, 60000);

  it('不传 EdgeUserDataDir 时计划与今天一致，夹具才带 user-data-dir', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-02b-'));
    const exe = path.join(root, 'edge-stub.exe');
    const bare = path.join(root, 'edge-bare');
    const installed = path.join(root, 'edge-pwa');
    const localApp = path.join(root, 'localapp');
    const missing = path.join(root, 'edge-missing');
    const id = chromiumAppId('http://127.0.0.1:3001/');
    fs.mkdirSync(path.join(bare, 'Default'), { recursive: true });
    fs.mkdirSync(path.join(installed, 'Default', 'Web Applications', 'Manifest Resources', id), { recursive: true });
    fs.mkdirSync(path.join(localApp, 'Microsoft', 'Edge', 'User Data', 'Default', 'Web Applications', 'Manifest Resources', id), { recursive: true });
    fs.writeFileSync(exe, '');
    fs.rmSync(missing, { recursive: true, force: true });
    const run = (dir: string, extra: Record<string, string> = {}) => ps(['-File', TRIAL, '-PrintPlan', ...(dir ? ['-EdgeUserDataDir', dir] : [])], { LAOJI_LAUNCH_EDGE: exe, ...extra });
    const plain = run('', { LOCALAPPDATA: localApp });
    expect(plain.status).toBe(0);
    expect(field(plain.stdout, 'branch')).toBe('pwa');
    expect(field(plain.stdout, 'window')).toBe('"' + exe + '" --profile-directory=Default --app-id=' + id);
    expect(plain.stdout).not.toContain('user-data-dir');
    expect(field(plain.stdout, 'trial-argv')).toBe('--port 3001 --bridge');
    const pwa = run(installed);
    expect(field(pwa.stdout, 'branch')).toBe('pwa');
    expect(field(pwa.stdout, 'window')).toBe('"' + exe + '" --user-data-dir="' + installed + '" --profile-directory=Default --app-id=' + id);
    expect(field(pwa.stdout, 'edge-user-data')).toBe(installed);
    const browser = run(bare);
    expect(field(browser.stdout, 'branch')).toBe('app');
    expect(field(browser.stdout, 'window')).toBe('"' + exe + '" --user-data-dir="' + bare + '" --app=http://127.0.0.1:3001/');
    expect(run(missing).status).toBe(0);
    expect(fs.existsSync(missing)).toBe(false);
    expect(fs.readFileSync(TRIAL, 'utf8')).not.toMatch(/\$profile\b/);
    fs.rmSync(root, { recursive: true, force: true });
  }, 30000);

  it('目录名带空格时 pwa 和 app 的 window 都给 user-data-dir 加引号', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-02b-space-'));
    const exe = path.join(root, 'edge-stub.exe');
    const installed = path.join(root, 'edge user data');
    const bare = path.join(root, 'edge bare data');
    const id = chromiumAppId('http://127.0.0.1:3001/');
    const quoted = (dir: string) => '--user-data-dir="' + dir + '"';
    fs.mkdirSync(path.join(installed, 'Default', 'Web Applications', 'Manifest Resources', id), {
      recursive: true,
    });
    fs.mkdirSync(path.join(bare, 'Default'), { recursive: true });
    fs.writeFileSync(exe, '');
    const run = (dir: string) =>
      ps(['-File', TRIAL, '-PrintPlan', '-EdgeUserDataDir', dir], { LAOJI_LAUNCH_EDGE: exe });
    try {
      const pwa = run(installed);
      expect(pwa.status).toBe(0);
      expect(field(pwa.stdout, 'branch')).toBe('pwa');
      expect(field(pwa.stdout, 'window')).toBe(
        '"' + exe + '" ' + quoted(installed) + ' --profile-directory=Default --app-id=' + id,
      );
      expect(field(pwa.stdout, 'window')).toContain('--profile-directory=');
      expect(field(pwa.stdout, 'window')).toContain('--app-id=');
      expect(field(pwa.stdout, 'edge-user-data')).toBe(installed);
      const app = run(bare);
      expect(app.status).toBe(0);
      expect(field(app.stdout, 'branch')).toBe('app');
      expect(field(app.stdout, 'window')).toBe(
        '"' + exe + '" ' + quoted(bare) + ' --app=http://127.0.0.1:3001/',
      );
      expect(field(app.stdout, 'window')).toContain('--app=');
      expect(field(app.stdout, 'edge-user-data')).toBe(bare);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 30000);
});
