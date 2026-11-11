import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO = path.resolve(__dirname, '../../..');
const LAUNCHER = path.join(REPO, 'scripts/local/laoji-trial.ps1');
const MAIL = path.join(REPO, 'scripts/local/open-mailpit.ps1');
const FIXTURE = path.join(REPO, 'web/tests/fixtures/trial-3ea27879-args.mjs');
const CASES = path.join(REPO, 'web/tests/fixtures/trial-launch-r2-cases.ps1');

function argvFromLauncher(text: string) {
  const match = text.match(/\$TrialArgv = @\(([^)]*)\)/);
  if (!match) return [];
  return [...match[1].matchAll(/'([^']*)'/g)].map((hit) => hit[1]);
}

describe('trial launch r2', () => {
  it('旧 trial.mjs 参数不接受 --worker，启动器也不传', () => {
    const launcher = fs.readFileSync(LAUNCHER, 'utf8');
    const argv = argvFromLauncher(launcher);
    expect(argv).toEqual(['--port', '3001', '--bridge']);
    expect(launcher).not.toContain('--worker');
    expect(launcher).toContain('$TrialArgv');
    expect(launcher).toContain("if ($code -ne 0)");
    expect(launcher).toContain("ErrorActionPreference = 'Continue'");
    expect(launcher).toContain('Get-Content -LiteralPath `$p -Tail 1 -Encoding UTF8');
    expect(launcher).toContain('AppActivate');
    expect(launcher).toContain('SetForegroundWindow');
    expect(launcher).toContain('UseShellExecute = $false');
    expect(launcher).toContain('CreateNoWindow = $true');
    expect(launcher).toContain('[int]$TimeoutSec = 60');
    expect(launcher).toContain('RedirectStandardInput = $true');
    expect(launcher).toContain('[int[]]$DenyPids = @()');
    expect(launcher).toContain('LAOJI_TRIAL_DENY_PIDS');
    expect(launcher).not.toContain('30012');
    expect(launcher).not.toContain('32668');
    expect(launcher).toContain('D:\\codeSpace\\BigModel\\laoji\\tmp\\trial-launch\\temp');
    expect(launcher).toContain('D:\\codeSpace\\BigModel\\laoji\\tmp\\trial-launch\\sb');
    expect(launcher).toContain('D:\\codeSpace\\BigModel\\laoji\\tmp\\trial-worker\\temp');
    expect(launcher).not.toContain('fx-trial-launcher-sb');
    expect(launcher).not.toContain('setx');
    expect(launcher).toContain('3001 仍开着、没有 worker 在跑');
    // 运维评审：supabase start 首次拉镜像慢，用 180 秒；status -o env 仍用默认 60 秒。
    expect(launcher).toContain("Invoke-NpxOrFail -Exe $sb -ArgLine 'start' -TimeoutSec 180 -Dir $cli");
    expect(launcher).not.toContain("Invoke-NpxOrFail -Exe $sb -ArgLine 'start' -Dir $cli");
    expect(launcher).toContain("Invoke-NpxOrFail -Exe $sb -ArgLine 'status -o env' -Dir $cli");
    expect(launcher).toContain('Exit-TrialFail (Get-SwitchFailText $sw.Reason)');
    expect(launcher).toContain('[IO.File]::Replace');
    expect(launcher).toContain('Start-Transcript');
    expect(launcher).toContain('Clear-TrialBaseUrl');
    expect(launcher).toContain('Show-TrialNodeHost');
    expect(launcher).toContain("ChangeExtension($LaunchLog, '.transcript.log')");
    expect(launcher).toContain("foreach ($n in @('XAI_BASE_URL','OPENAI_BASE_URL','DEEPSEEK_BASE_URL'))");
    expect(launcher).not.toMatch(/Stop-Process|supabase stop|:3100/i);
    // 超时只结束本函数刚启动的子进程树，taskkill 只此一处。
    expect(launcher.match(/taskkill/gi) ?? []).toHaveLength(1);
    expect(launcher).toContain('& taskkill.exe /T /F /PID $id');
    const mail = fs.readFileSync(MAIL, 'utf8');
    expect(mail).toContain('http://127.0.0.1:55324');
    expect(mail).toContain('Show-BrowserFront');
    const run = (args: string[]) => {
      const got = spawnSync(process.execPath, [FIXTURE, ...args], { encoding: 'utf8' });
      expect(got.status).toBe(0);
      return JSON.parse(got.stdout) as { error?: string; bridge?: boolean; port?: string };
    };
    const ok = run(argv);
    expect(ok.error).toBeUndefined();
    expect(ok.bridge).toBe(true);
    expect(ok.port).toBe('3001');
    expect(run([...argv, '--worker', FIXTURE]).error).toBe('args');
  });

  it('执行日志、弹窗、stderr、换 worker 和 npx 超时', () => {
    const root = path.join(REPO, 'web/test-results');
    fs.mkdirSync(root, { recursive: true });
    const work = fs.mkdtempSync(path.join(root, 'fu-trial-r2-'));
    const got = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', CASES, '-Repo', REPO, '-Work', work],
      { encoding: 'utf8', timeout: 120000 },
    );
    if (got.status !== 0) {
      const err = `${got.stdout}\n${got.stderr}`.slice(0, 4000);
      throw new Error(`cases ${got.status}: ${err}`);
    }
    expect(fs.readFileSync(path.join(work, 'result.json'), 'utf8')).toContain('"ok":true');
    const launchLog = fs.readFileSync(path.join(work, 'trial-launch.log'), 'utf8');
    expect(launchLog).toContain('端口失败：中文');
    expect(launchLog).not.toContain('fixture-bridge-token-value');
    const proof = fs.readFileSync(path.join(work, 'proof.json'), 'utf8');
    expect(proof).not.toContain('fixture-bridge-token-value');
    expect(proof).toContain('"token":"set"');
    fs.rmSync(work, { recursive: true, force: true });
  }, 120000);
});
