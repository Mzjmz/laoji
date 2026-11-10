import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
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
    expect(src.replaceAll('D:\\codeSpace\\BigModel\\laoji\\tmp', '').toLowerCase()).not.toContain('laoji');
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
    expect(src).toContain('SUPABASE_CLI');
    expect(src).toContain('GATE_ISODB_CLI');
    expect(src).toContain('Local\\gate-isodb-ports');
    expect(src).toContain('.port-locks');
    expect(src).toContain('$FallbackCli');
    expect(src).toContain('D:\\codeSpace\\BigModel\\laoji\\tmp\\gate-isodb');
    expect(src).not.toMatch(/\$env:TEMP/);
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
    const rooted = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', "$env:TEMP='C:\\gate-temp-should-not-be-used'; $env:TMP=$env:TEMP; . '" + SCRIPT.replaceAll("'", "''") + "' -Name 'fxprobea'; $want=Join-Path 'D:\\codeSpace\\BigModel\\laoji\\tmp\\gate-isodb' 'fxprobea'; if ($Work -ne $want) { exit 1 }; if ($Work.ToLower().StartsWith($env:TEMP.ToLower())) { exit 2 }; if (-not (Test-Path -LiteralPath $GateRoot)) { exit 3 }; Write-Output 'root-ok'"], { encoding: 'utf8', windowsHide: true });
    expect(rooted.status, `${rooted.stdout}\n${rooted.stderr}`.slice(0, 500)).toBe(0);
    expect(rooted.stdout).toContain('root-ok');
  });

  it('两路同时领端口不会拿到同一组 561xx', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-isodb-probe-'));
    const child = path.join(dir, 'child.ps1');
    const parent = path.join(dir, 'parent.ps1');
    const q = (value: string) => value.replaceAll("'", "''");
    const start = "-NoProfile','-ExecutionPolicy','Bypass','-File',$child,'-ProbeName";
    fs.writeFileSync(child, [
      'param([Parameter(Mandatory=$true)][string]$ProbeName)',
      "$ErrorActionPreference='Stop'; $dir=Split-Path -Parent $MyInvocation.MyCommand.Path; Set-Content -LiteralPath (Join-Path $dir ($ProbeName+'.ready')) -Value ready -Encoding ASCII; $deadline=(Get-Date).AddSeconds(25)",
      'while (-not (Test-Path -LiteralPath $env:PROBE_GO)) { if ((Get-Date) -gt $deadline) { exit 2 }; Start-Sleep -Milliseconds 20 }',
      ". $env:PROBE_SCRIPT -Name $ProbeName; $ErrorActionPreference='Stop'; $ports=Get-FreePorts 11; if ($ports.Count -ne 11) { exit 3 }",
      "Set-Content -LiteralPath (Join-Path $dir ($ProbeName+'.ports')) -Value ($ports -join ',') -Encoding ASCII; while (-not (Test-Path -LiteralPath $env:PROBE_RELEASE)) { if ((Get-Date) -gt $deadline.AddSeconds(25)) { exit 2 }; Start-Sleep -Milliseconds 20 }; exit 0",
    ].join('\r\n'), 'utf8');
    fs.writeFileSync(parent, [
      "$ErrorActionPreference='Stop'; $script='" + q(SCRIPT) + "'; . $script -Name 'fxprobea'; $ErrorActionPreference='Stop'",
      "$a=Get-FreePorts 11; $Name='fxprobeb'; $b=Get-FreePorts 11; if ($a.Count -ne 11 -or $b.Count -ne 11) { Write-Output 'seq-count'; exit 1 }",
      "$set=New-Object 'System.Collections.Generic.HashSet[int]'; foreach ($p in $a) { $n=[int]$p; if ($n -lt 56100 -or $n -gt 56999) { exit 1 }; [void]$set.Add($n) }; foreach ($p in $b) { if ($set.Contains([int]$p)) { Write-Output 'seq-overlap'; exit 1 } }",
      "$Name='fxprobea'; Release-OwnClaims; $Name='fxprobeb'; Release-OwnClaims; $env:PROBE_SCRIPT=$script; $env:PROBE_GO='" + q(path.join(dir, 'go')) + "'; $env:PROBE_RELEASE='" + q(path.join(dir, 'release')) + "'; $child='" + q(child) + "'",
      "$p1=Start-Process powershell.exe -ArgumentList @('" + start + "','fxprobea') -PassThru -WindowStyle Hidden",
      "$p2=Start-Process powershell.exe -ArgumentList @('" + start + "','fxprobeb') -PassThru -WindowStyle Hidden",
      "$readyA='" + q(path.join(dir, 'fxprobea.ready')) + "'; $readyB='" + q(path.join(dir, 'fxprobeb.ready')) + "'; $portsA='" + q(path.join(dir, 'fxprobea.ports')) + "'; $portsB='" + q(path.join(dir, 'fxprobeb.ports')) + "'",
      '$until=(Get-Date).AddSeconds(20); while ((-not (Test-Path -LiteralPath $readyA)) -or (-not (Test-Path -LiteralPath $readyB))) { if ((Get-Date) -gt $until) { Write-Output "ready-timeout"; exit 4 }; Start-Sleep -Milliseconds 50 }',
      "Set-Content -LiteralPath $env:PROBE_GO -Value go -Encoding ASCII; $until=(Get-Date).AddSeconds(20); while ((-not (Test-Path -LiteralPath $portsA)) -or (-not (Test-Path -LiteralPath $portsB))) { if ((Get-Date) -gt $until) { Write-Output 'ports-timeout'; exit 4 }; Start-Sleep -Milliseconds 50 }",
      "$pa=@((Get-Content -LiteralPath $portsA -Raw).Trim().Split(',')); $pb=@((Get-Content -LiteralPath $portsB -Raw).Trim().Split(',')); Set-Content -LiteralPath $env:PROBE_RELEASE -Value go -Encoding ASCII",
      "[void]$p1.WaitForExit(20000); [void]$p2.WaitForExit(20000); if ($pa.Count -ne 11 -or $pb.Count -ne 11) { Write-Output 'par-count'; exit 1 }",
      "$set2=New-Object 'System.Collections.Generic.HashSet[int]'; foreach ($p in $pa) { $n=[int]$p; if ($n -lt 56100 -or $n -gt 56999) { exit 1 }; [void]$set2.Add($n) }; foreach ($p in $pb) { if ($set2.Contains([int]$p)) { Write-Output 'par-overlap'; exit 1 } }",
      "$Name='fxprobea'; Release-OwnClaims; $Name='fxprobeb'; Release-OwnClaims; Write-Output 'ok'",
    ].join('\r\n'), 'utf8');
    try {
      const run = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', parent], { encoding: 'utf8', windowsHide: true });
      expect(run.status, `${run.stdout}\n${run.stderr}`.slice(0, 800)).toBe(0);
      expect(run.stdout).toContain('ok');
    } finally {
      spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', "$ErrorActionPreference='Continue'; . '" + q(SCRIPT) + "' -Name 'fxprobea'; Release-OwnClaims; $Name='fxprobeb'; Release-OwnClaims"], { encoding: 'utf8', windowsHide: true });
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
