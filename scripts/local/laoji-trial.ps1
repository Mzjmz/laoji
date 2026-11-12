param(
  [int[]]$DenyPids = @(), [int]$Port = 0, [string]$Stack = '', [string]$HealthUrl = '',
  [int]$HealthPort = 0, [string]$BridgeDir = '', [string]$Worker = '', [string]$EdgeUserDataDir = '', [switch]$DryRun, [switch]$PrintPlan
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$LaunchPort = $Port; $LaunchStack = $Stack; $LaunchHealthUrl = $HealthUrl; $LaunchHealthPort = $HealthPort; $LaunchBridge = $BridgeDir; $LaunchWorker = $Worker
$script:DryRun = [bool]$DryRun -or ($env:LAOJI_LAUNCH_DRYRUN -eq '1'); $script:PrintPlan = [bool]$PrintPlan -or ($env:LAOJI_LAUNCH_PRINT_PLAN -eq '1')
$script:EdgeUserData = $(if ($EdgeUserDataDir) { $EdgeUserDataDir.Trim() } else { '' })
$Root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$Scfg = 'D:\codeSpace\BigModel\laoji\wt\S-CFG'
$Trial = Join-Path $PSScriptRoot 'trial.mjs'
$Web = Join-Path $Root 'web'
$LaunchLog = 'D:\codeSpace\BigModel\laoji\tmp\trial-launch.log'
if ($env:LAOJI_TRIAL_LOG) { $LaunchLog = $env:LAOJI_TRIAL_LOG }
$BridgeDir = 'D:\codeSpace\BigModel\laoji\wt\bridge-trial'; $LauncherPath = Join-Path $BridgeDir 'launcher.json'; $BridgeLog = Join-Path $BridgeDir 'bridge-worker.log'
$BundledWorker = Join-Path $Root 'tools\bridge-worker\worker.mjs'; $MainWorker = 'D:\codeSpace\BigModel\laoji\wt\trial-worker-main\tools\bridge-worker\worker.mjs'
$TrialArgv = @('--port', '3001', '--bridge'); $Utf8 = New-Object System.Text.UTF8Encoding $false
$DefaultBridge = $BridgeDir; $DefaultWorker = $MainWorker; $script:AppPort = 3001
if ($PSBoundParameters.ContainsKey('Port') -and $LaunchPort -gt 0) { $script:AppPort = $LaunchPort } elseif ($env:LAOJI_LAUNCH_PORT -match '^\d+$') { $script:AppPort = [int]$env:LAOJI_LAUNCH_PORT }
if ($script:AppPort -lt 1 -or $script:AppPort -gt 65535) { $script:AppPort = 3001 }
$script:HealthUri = 'http://127.0.0.1:55321/auth/v1/health'
if ($PSBoundParameters.ContainsKey('HealthUrl') -and $LaunchHealthUrl) { $script:HealthUri = $LaunchHealthUrl.Trim() } elseif ($env:LAOJI_LAUNCH_HEALTH_URL) { $script:HealthUri = $env:LAOJI_LAUNCH_HEALTH_URL.Trim() } else {
  $hp = 0; if ($PSBoundParameters.ContainsKey('HealthPort') -and $LaunchHealthPort -gt 0) { $hp = $LaunchHealthPort } elseif ($env:LAOJI_LAUNCH_HEALTH_PORT -match '^\d+$') { $hp = [int]$env:LAOJI_LAUNCH_HEALTH_PORT }
  if ($hp -gt 0) { $script:HealthUri = "http://127.0.0.1:$hp/auth/v1/health" }
}
if ($PSBoundParameters.ContainsKey('BridgeDir') -and $LaunchBridge) { $BridgeDir = $LaunchBridge } elseif ($env:LAOJI_LAUNCH_BRIDGE) { $BridgeDir = $env:LAOJI_LAUNCH_BRIDGE }
$LauncherPath = Join-Path $BridgeDir 'launcher.json'; $BridgeLog = Join-Path $BridgeDir 'bridge-worker.log'
if ($BridgeDir -ne $DefaultBridge) { $TrialArgv += @('--bridge-dir', $BridgeDir) }
if ($PSBoundParameters.ContainsKey('Worker') -and $LaunchWorker) { $MainWorker = $LaunchWorker } elseif ($env:LAOJI_LAUNCH_WORKER) { $MainWorker = $env:LAOJI_LAUNCH_WORKER }
$script:StackLabel = $Scfg; $stackIn = ''; if ($PSBoundParameters.ContainsKey('Stack') -and $LaunchStack) { $stackIn = $LaunchStack } elseif ($env:LAOJI_LAUNCH_STACK) { $stackIn = $env:LAOJI_LAUNCH_STACK }
if ($stackIn -and $stackIn -ne 'trial' -and $stackIn -ne $Scfg) { $script:StackLabel = $stackIn }
$script:StackRoot = $script:StackLabel; $script:LoginUrl = 'http://127.0.0.1:3001/login'; $script:OpenUrl = "http://127.0.0.1:$($script:AppPort)/"
if ($script:AppPort -ne 3001) { $script:LoginUrl = "http://127.0.0.1:$($script:AppPort)/login"; $TrialArgv[1] = [string]$script:AppPort }
$script:SupabasePort = 55321
try {
  $healthParsed = [Uri]$script:HealthUri
  $healthHost = $healthParsed.Host; if (($healthHost -eq '127.0.0.1' -or $healthHost -eq 'localhost') -and $healthParsed.Port -ge 1 -and $healthParsed.Port -le 65535) { $script:SupabasePort = [int]$healthParsed.Port }
} catch { }
if ($script:SupabasePort -ne 55321) { $TrialArgv += @('--supabase-port', [string]$script:SupabasePort) }
$script:IsDefault = ($script:AppPort -eq 3001) -and ($script:HealthUri -eq 'http://127.0.0.1:55321/auth/v1/health') -and ($BridgeDir -eq $DefaultBridge) -and ($MainWorker -eq $DefaultWorker) -and ($script:StackRoot -eq $Scfg)
if (-not $PSBoundParameters.ContainsKey('DenyPids') -and $env:LAOJI_TRIAL_DENY_PIDS) {
  $DenyPids = @($env:LAOJI_TRIAL_DENY_PIDS -split '[,\s]+' | Where-Object { $_ -match '^\d+$' } | ForEach-Object { [int]$_ })
}
$TrialTemp = 'D:\codeSpace\BigModel\laoji\tmp\trial-launch\temp'
$TrialSb = 'D:\codeSpace\BigModel\laoji\tmp\trial-launch\sb'
if (-not $script:PrintPlan -and -not $script:DryRun) {
  $env:TEMP = $TrialTemp
  $env:TMP = $TrialTemp
  foreach ($made in @($TrialTemp, $TrialSb)) {
    if (-not [IO.Directory]::Exists($made)) { [void][IO.Directory]::CreateDirectory($made) }
  }
}

function Show-TrialReason {
  $path = $LaunchLog.Replace("'", "''")
  $popup = @"
`$p = '$path'
`$line = Get-Content -LiteralPath `$p -Tail 1 -Encoding UTF8 -ErrorAction SilentlyContinue
if (-not `$line) { `$line = 'trial: fail' }
if (`$env:LAOJI_TRIAL_POPUP_FILE) { `$enc = New-Object System.Text.UTF8Encoding `$false; [IO.File]::WriteAllText(`$env:LAOJI_TRIAL_POPUP_FILE, [string]`$line, `$enc); return }
Add-Type -AssemblyName System.Windows.Forms
[void][System.Windows.Forms.MessageBox]::Show([string]`$line, '老己')
"@
  if ($env:LAOJI_TRIAL_POPUP_FILE) { Invoke-Expression $popup; return }
  $bytes = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($popup))
  Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') -WindowStyle Hidden -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $bytes) | Out-Null
}

function Write-TrialFail([string]$Reason) {
  $dir = Split-Path -Parent $LaunchLog
  if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  $flat = ([string]$Reason -replace '[\r\n]+', ' ').Trim()
  if (-not $flat) { $flat = 'trial: fail' }
  if ($flat.Length -gt 500) { $flat = $flat.Substring(0, 500) }
  $stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
  [IO.File]::AppendAllText($LaunchLog, "$stamp $flat`r`n", $Utf8)
  try { Show-TrialReason } catch { }
}

function Exit-TrialFail([string]$Reason) {
  Write-TrialFail $Reason
  Write-Output $Reason
  exit 1
}
function Get-SwitchFailText([string]$Reason) {
  $why = ([string]$Reason).Trim()
  if (-not $why) { $why = 'worker: fail' }
  return "3001 仍开着、没有 worker 在跑（$why）"
}

function Get-LocalCode([string]$Uri, [int]$TimeoutMs) {
  $code = 0; $client = $null; $stream = $null
  try {
    $parsed = [Uri]$Uri
    if ($parsed.Scheme -eq 'http') {
      $port = [int]$parsed.Port; if ($port -lt 1) { $port = 80 }
      $client = New-Object System.Net.Sockets.TcpClient
      $wait = $client.BeginConnect($parsed.Host, $port, $null, $null)
      if ($wait.AsyncWaitHandle.WaitOne($TimeoutMs)) {
        $client.EndConnect($wait); $stream = $client.GetStream(); $stream.ReadTimeout = $TimeoutMs; $stream.WriteTimeout = $TimeoutMs
        $path = $parsed.PathAndQuery; if (-not $path) { $path = '/' }
        $payload = 'GET ' + $path + " HTTP/1.0`r`nHost: " + $parsed.Host + "`r`nConnection: close`r`n`r`n"
        $bytes = [Text.Encoding]::ASCII.GetBytes($payload); $stream.Write($bytes, 0, $bytes.Length)
        $buf = New-Object byte[] 64; $n = $stream.Read($buf, 0, $buf.Length)
        if ($n -ge 12 -and ([Text.Encoding]::ASCII.GetString($buf, 0, $n) -match '^HTTP/\d+\.\d+\s+(\d{3})')) { $code = [int]$Matches[1] }
      }
    }
  } catch { $code = 0 } finally {
    if ($stream) { try { $stream.Close() } catch { } }; if ($client) { try { $client.Close() } catch { } }
  }
  return $code
}
function Test-SupabaseUp { return (Get-LocalCode $script:HealthUri 3000) -eq 200 }

function New-CliRoot {
  $src = [IO.File]::ReadAllText((Join-Path $Scfg 'supabase\config.toml'))
  $toml = [regex]::Replace($src, '\r?\n\[inbucket\][\s\S]*?(?=\r?\n\[|\s*$)', "`n")
  $root = $TrialSb
  if (-not (Test-Path -LiteralPath $root)) { New-Item -ItemType Directory -Force -Path $root | Out-Null }
  $destDir = Join-Path $root 'supabase'
  New-Item -ItemType Directory -Force -Path $destDir | Out-Null
  [IO.File]::WriteAllText((Join-Path $destDir 'config.toml'), $toml, $Utf8)
  $link = Join-Path $destDir 'migrations'
  $target = Join-Path $Scfg 'supabase\migrations'
  if ((Test-Path -LiteralPath $target) -and -not (Test-Path -LiteralPath $link)) {
    New-Item -ItemType Junction -Path $link -Target $target | Out-Null
  }
  return $root
}

# Continue plus cmd.exe: PS 5.1 Stop turns native stderr into a terminating NativeCommandError.
function Invoke-At([string]$Dir, [string]$Line) {
  $ErrorActionPreference = 'Continue'
  Push-Location $Dir
  try { return @(cmd.exe /d /s /c "$Line 2>nul <NUL") }
  finally { Pop-Location }
}

$SupabaseCliVersion = '3.0.0'
function Find-SupabaseCli {
  $cache = @(cmd.exe /d /s /c "npm config get cache 2>nul") | Select-Object -First 1
  if (-not $cache) { return $null }
  $npx = Join-Path $cache.Trim() '_npx'
  if (-not (Test-Path -LiteralPath $npx)) { return $null }
  foreach ($dir in Get-ChildItem -LiteralPath $npx -Directory) {
    $pkg = Join-Path $dir.FullName 'node_modules\supabase\package.json'
    $bin = Join-Path $dir.FullName 'node_modules\.bin\supabase.cmd'
    if (-not ((Test-Path -LiteralPath $pkg) -and (Test-Path -LiteralPath $bin))) { continue }
    try { $v = (Get-Content -LiteralPath $pkg -Raw | ConvertFrom-Json).version } catch { continue }
    if ($v -eq $SupabaseCliVersion -and $bin -notmatch '\s') { return $bin }
  }
  return $null
}

function Move-WindowFront([System.Diagnostics.Process]$Proc) {
  try {
    if (-not $Proc) { return $false }
    $shell = New-Object -ComObject WScript.Shell
    foreach ($i in 1..8) { try { if ($shell.AppActivate($Proc.Id)) { return $true } } catch { }; Start-Sleep -Milliseconds 200 }
    try { $Proc.Refresh() } catch { return $false }
    $handle = $Proc.MainWindowHandle
    if ($handle -eq [IntPtr]::Zero) { return $false }
    if (-not ('LaojiFg' -as [type])) { Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class LaojiFg { [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow); }' }
    [void][LaojiFg]::ShowWindow($handle, 9); [void][LaojiFg]::SetForegroundWindow($handle); return $true
  } catch { return $false }
}
function Show-BrowserFront([string]$Url) { try { return Move-WindowFront (Start-Process -FilePath $Url -PassThru) } catch { return $false } }
function Test-Worker915([string]$Path) {
  if (-not $Path -or -not (Test-Path -LiteralPath $Path)) { return $false }
  $body = [IO.File]::ReadAllText($Path)
  $start = $body.IndexOf('function defaultSlotsBusy')
  if ($start -lt 0 -or $body.IndexOf('function ownChildCount()') -lt 0) { return $false }
  $slice = $body.Substring($start, [Math]::Min(280, $body.Length - $start))
  return $slice.Contains('return Promise.resolve(ownChildCount())') -and -not $slice.Contains('tasklist')
}
function Test-BundledCommand([string]$Cmd, [string]$Bundled) {
  if ([string]::IsNullOrWhiteSpace($Cmd) -or [string]::IsNullOrWhiteSpace($Bundled)) { return $false }
  $left = $Cmd.Replace('/', '\').ToLower(); $right = $Bundled.Replace('/', '\').ToLower()
  if ($left.Contains('grok.exe')) { return $false }
  return $left.Contains($right)
}
function Test-PidAlive([int]$ProcId) {
  if ($ProcId -le 0) { return $false }
  try { return -not [Diagnostics.Process]::GetProcessById($ProcId).HasExited } catch { return $false }
}
function End-OwnedPid([int]$ProcId) {
  if ($ProcId -le 0 -or $DenyPids -contains $ProcId) { return $false }
  try { [Diagnostics.Process]::GetProcessById($ProcId).Kill(); return $true } catch { return $false }
}

function Read-ProcessEnvMap([int]$ProcId) {
  if (-not ('LaojiEnv' -as [type])) {
    Add-Type -TypeDefinition @'
using System; using System.Text; using System.Runtime.InteropServices;
public class LaojiEnv {
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(int a, bool i, int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern bool ReadProcessMemory(IntPtr h, IntPtr addr, byte[] buf, int n, out int read);
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr h, int c, ref PBI info, int len, out int ret);
  [StructLayout(LayoutKind.Sequential)] public struct PBI { public IntPtr R1; public IntPtr Peb; public IntPtr R2; public IntPtr R3; public IntPtr Pid; public IntPtr Parent; }
  static long I64(IntPtr h, long addr) { byte[] b = new byte[8]; int n; if (!ReadProcessMemory(h, new IntPtr(addr), b, 8, out n) || n != 8) return 0; return BitConverter.ToInt64(b, 0); }
  static int I32(IntPtr h, long addr) { byte[] b = new byte[4]; int n; if (!ReadProcessMemory(h, new IntPtr(addr), b, 4, out n) || n != 4) return 0; return BitConverter.ToInt32(b, 0); }
  public static string Read(int pid) {
    IntPtr h = OpenProcess(0x0410, false, pid); if (h == IntPtr.Zero) return "";
    try {
      PBI info = new PBI(); int ret; if (NtQueryInformationProcess(h, 0, ref info, Marshal.SizeOf(typeof(PBI)), out ret) != 0) return "";
      long pp = I64(h, info.Peb.ToInt64() + 0x20); if (pp == 0) return "";
      long env = I64(h, pp + 0x80); int size = I32(h, pp + 0x3F0); if (env == 0 || size <= 0 || size > 1048576) return "";
      byte[] buf = new byte[size]; int n; if (!ReadProcessMemory(h, new IntPtr(env), buf, size, out n)) return "";
      return Encoding.Unicode.GetString(buf, 0, n);
    } finally { CloseHandle(h); }
  }
}
'@
  }
  $text = [LaojiEnv]::Read($ProcId)
  if (-not $text) { return $null }
  $map = @{}
  foreach ($part in ($text -split "`0")) { if (-not $part) { continue }; $eq = $part.IndexOf('='); if ($eq -gt 0) { $map[$part.Substring(0, $eq)] = $part.Substring($eq + 1) } }
  return $map
}
function Test-BridgeEnv($Map) {
  if (-not $Map -or $Map['APP_ENV'] -ne 'dev' -or $Map['AUTH_USE_SUPABASE_OTP'] -ne 'true') { return $false }
  if ($Map['PREP_REPO'] -ne 'supabase' -or $Map['PPT_REPO'] -ne 'supabase') { return $false }
  if ($Map['LLM_PROVIDER'] -ne 'bridge' -or $Map['EMBEDDING_PROVIDER'] -ne 'mock' -or $Map['NEXT_PUBLIC_API_MOCKING']) { return $false }
  foreach ($key in @('LLM_BRIDGE_URL', 'LLM_BRIDGE_TOKEN', 'BRIDGE_DEV_SLOTS')) { if ([string]::IsNullOrWhiteSpace([string]$Map[$key])) { return $false } }
  return $Map['BRIDGE_WT_DIR'] -eq $BridgeDir
}

function Clear-TrialBaseUrl($Map) {
  foreach ($n in @('XAI_BASE_URL','OPENAI_BASE_URL','DEEPSEEK_BASE_URL')) {
    Remove-Item -Path "Env:$n" -ErrorAction SilentlyContinue
    if ($Map -and $Map.ContainsKey($n)) { [void]$Map.Remove($n) }
  }
}
function Show-TrialNodeHost {
  foreach ($path in @($script:NodeOut, $script:NodeErr)) {
    if (-not $path -or -not (Test-Path -LiteralPath $path)) { continue }
    try { Get-Content -LiteralPath $path -Encoding UTF8 -ErrorAction SilentlyContinue | Out-Host } catch { }
  }
}
function Start-MainWorker($EnvMap, [string]$WorkerPath) {
  $node = (Get-Command node -ErrorAction SilentlyContinue).Source
  if (-not $node -or -not $WorkerPath) { return 0 }
  $copy = @{}; foreach ($key in $EnvMap.Keys) { if ($null -ne $EnvMap[$key]) { $copy[$key] = [string]$EnvMap[$key] } }
  if (-not $copy['SystemRoot'] -and $env:SystemRoot) { $copy['SystemRoot'] = $env:SystemRoot }
  if (-not $copy['PATH'] -and $env:PATH) { $copy['PATH'] = $env:PATH }
  Clear-TrialBaseUrl $copy
  $workerTemp = 'D:\codeSpace\BigModel\laoji\tmp\trial-worker\temp'
  if (-not (Test-Path -LiteralPath $workerTemp)) { New-Item -ItemType Directory -Force -Path $workerTemp | Out-Null }
  $copy['TEMP'] = $workerTemp
  $copy['TMP'] = $workerTemp
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $node; $psi.Arguments = '"' + $WorkerPath + '"'; $psi.WorkingDirectory = Split-Path -Parent $WorkerPath
  $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true; $psi.WindowStyle = 'Hidden'
  $psi.RedirectStandardInput = $true; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
  foreach ($key in @($psi.EnvironmentVariables.Keys)) { [void]$psi.EnvironmentVariables.Remove($key) }
  foreach ($key in $copy.Keys) { $psi.EnvironmentVariables[$key] = $copy[$key] }
  $proc = New-Object System.Diagnostics.Process; $proc.StartInfo = $psi
  if (-not $proc.Start()) { return 0 }
  $proc.StandardInput.Close(); $proc.add_OutputDataReceived({ }); $proc.add_ErrorDataReceived({ })
  $proc.BeginOutputReadLine(); $proc.BeginErrorReadLine(); return [int]$proc.Id
}

function Write-LauncherWorker([string]$Path, [int]$WorkerPid) {
  $raw = [IO.File]::ReadAllText($Path)
  if ($raw -notmatch '"worker"\s*:\s*\d+') { return $false }
  $updated = [regex]::Replace($raw, '"worker"\s*:\s*\d+', ('"worker":' + $WorkerPid), 1)
  $tmp = $Path + '.' + [Guid]::NewGuid().ToString('N') + '.tmp'
  $bak = $Path + '.' + [Guid]::NewGuid().ToString('N') + '.bak'
  [IO.File]::WriteAllText($tmp, $updated, $Utf8)
  try { [IO.File]::Replace($tmp, $Path, $bak); Remove-Item -LiteralPath $bak -Force -ErrorAction SilentlyContinue; return $true } catch {
    foreach ($junk in @($tmp, $bak)) { if (Test-Path -LiteralPath $junk) { Remove-Item -LiteralPath $junk -Force -ErrorAction SilentlyContinue } }
    return $false
  }
}
function Wait-PidDown([int]$ProcId, [int]$Seconds, [scriptblock]$Alive) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  do { $up = if ($Alive) { [bool](& $Alive $ProcId) } else { Test-PidAlive $ProcId }; if (-not $up) { return $true }; Start-Sleep -Milliseconds 100 } while ((Get-Date) -lt $deadline)
  return $false
}
function Wait-WorkerIdle([string]$Log, [int64]$From, [int]$ProcId, [int]$Seconds, [scriptblock]$Alive) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    $up = if ($Alive) { [bool](& $Alive $ProcId) } else { Test-PidAlive $ProcId }
    if (-not $up) { return $false }
    if (Test-Path -LiteralPath $Log) {
      $stream = New-Object IO.FileStream($Log, 'Open', 'Read', 'ReadWrite')
      try {
        if ($From -lt $stream.Length) { [void]$stream.Seek($From, 'Begin'); $reader = New-Object IO.StreamReader($stream, [Text.Encoding]::UTF8); if ($reader.ReadToEnd() -match '"status"\s*:\s*"idle"') { return $true } }
      } finally { $stream.Close() }
    }
    Start-Sleep -Milliseconds 200
  }
  return $false
}

function Switch-TrialWorker {
  param([string]$Path, [int]$OwnerPid, [string]$Bundled, [string]$Main, [string]$Log, [scriptblock]$CommandOf, [scriptblock]$EnvOf, [scriptblock]$EndPid, [scriptblock]$Alive, [scriptblock]$StartWorker, [int]$IdleSeconds = 30, [int]$ExitSeconds = 15)
  $ended = New-Object System.Collections.Generic.List[int]
  $started = New-Object System.Collections.Generic.List[int]
  if (-not $CommandOf) { $CommandOf = { param($Id) try { (Get-CimInstance Win32_Process -Filter "ProcessId=$Id").CommandLine } catch { '' } } }
  if (-not $EnvOf) { $EnvOf = { param($Id) Read-ProcessEnvMap $Id } }
  if (-not $EndPid) { $EndPid = { param($Id) End-OwnedPid $Id } }
  if (-not $Alive) { $Alive = { param($Id) Test-PidAlive $Id } }
  if (-not $StartWorker) { $StartWorker = { param($Map, $File) Start-MainWorker $Map $File } }
  $fail = { param($Why) Write-TrialFail $Why; return @{ Ok = $false; Reason = $Why; Ended = @($ended); Started = @($started) } }
  $record = $null; try { $record = [IO.File]::ReadAllText($Path) | ConvertFrom-Json } catch { $record = $null }
  if (-not $record -or [int]$record.owner -ne $OwnerPid) { return (& $fail 'worker: owner') }
  $workerPid = [int]$record.worker
  if ($workerPid -le 0 -or $DenyPids -contains $workerPid) { return (& $fail 'worker: deny') }
  if (-not (Test-BundledCommand ([string](& $CommandOf $workerPid)) $Bundled)) { return (& $fail 'worker: pid') }
  if (-not (Test-Worker915 $Main)) { return (& $fail 'worker: missing #915') }
  $envMap = & $EnvOf $workerPid
  if (-not (Test-BridgeEnv $envMap)) { return (& $fail 'worker: env') }
  $ended.Add($workerPid) | Out-Null; & $EndPid $workerPid | Out-Null
  if (-not (Wait-PidDown $workerPid $ExitSeconds $Alive)) { return (& $fail 'worker: stuck') }
  $from = [int64]0; if (Test-Path -LiteralPath $Log) { $from = [int64](Get-Item -LiteralPath $Log).Length }
  $newPid = [int](& $StartWorker $envMap $Main)
  if ($newPid -le 0 -or $DenyPids -contains $newPid) { return (& $fail 'worker: start') }
  $started.Add($newPid) | Out-Null
  $live = if ($Alive) { [bool](& $Alive $newPid) } else { Test-PidAlive $newPid }
  if (-not $live -or -not (Wait-WorkerIdle $Log $from $newPid $IdleSeconds $Alive)) { $ended.Add($newPid) | Out-Null; & $EndPid $newPid | Out-Null; return (& $fail 'worker: idle') }
  if (-not (Write-LauncherWorker $Path $newPid)) { return (& $fail 'worker: launcher') }
  return @{ Ok = $true; Reason = ''; Ended = @($ended); Started = @($started) }
}

function Invoke-NativeContinue([string]$Line) {
  $ErrorActionPreference = 'Continue'
  $out = @(cmd.exe /d /s /c "$Line <NUL" 2>&1)
  return @{ Code = $LASTEXITCODE; Out = @($out | ForEach-Object { "$_" }) }
}
function Invoke-Bounded([string]$Exe, [string]$ArgLine, [int]$TimeoutSec = 60, [string]$Dir = '') {
  $ErrorActionPreference = 'Continue'
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $Exe; $psi.Arguments = $ArgLine; $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
  if ($Dir) { $psi.WorkingDirectory = $Dir }
  $psi.RedirectStandardInput = $true; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
  $proc = New-Object System.Diagnostics.Process; $proc.StartInfo = $psi; [void]$proc.Start(); $proc.StandardInput.Close()
  $outTask = $proc.StandardOutput.ReadToEndAsync(); $errTask = $proc.StandardError.ReadToEndAsync()
  if (-not $proc.WaitForExit($TimeoutSec * 1000)) {
    $id = [int]$proc.Id; $killed = $false
    if ($id -gt 0 -and $DenyPids -notcontains $id) {
      # Only the child this function just started, and its own tree (npx -> node -> docker CLI).
      try { & taskkill.exe /T /F /PID $id 2>&1 | Out-Null; $killed = ($LASTEXITCODE -eq 0) } catch { }
      if (-not $killed) { try { $proc.Kill(); $killed = $true } catch { } }
    }
    try { [void]$proc.WaitForExit(3000) } catch { }
    return @{ Code = 124; Pid = $id; TimedOut = $true; Killed = $killed; Out = @() }
  }
  $text = ''; try { $text = [string]$outTask.Result } catch { $text = '' }; try { [void]$errTask.Result } catch { }
  return @{ Code = $proc.ExitCode; Pid = [int]$proc.Id; TimedOut = $false; Killed = $false; Out = @($text -split '\r?\n') }
}

function Invoke-NpxOrFail([string]$Exe, [string]$ArgLine, [int]$TimeoutSec = 60, [string]$Dir = '') {
  $got = Invoke-Bounded $Exe $ArgLine $TimeoutSec $Dir; if ($got.TimedOut) { Exit-TrialFail 'npx: timeout' }; return $got
}
function Start-TrialNode {
  $ErrorActionPreference = 'Continue'
  $dir = Split-Path -Parent $LaunchLog
  if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  $script:NodeOut = Join-Path $dir ("trial-node-" + $PID + ".out"); $script:NodeErr = Join-Path $dir ("trial-node-" + $PID + ".err")
  return Start-Process -FilePath 'node' -ArgumentList (@('"' + $Trial + '"') + $TrialArgv) -WorkingDirectory $Web -PassThru -WindowStyle Hidden -RedirectStandardOutput $script:NodeOut -RedirectStandardError $script:NodeErr
}

function Read-TrialOut {
  if (-not $script:NodeOut -or -not (Test-Path -LiteralPath $script:NodeOut)) { return '' }
  return (([IO.File]::ReadAllText($script:NodeOut, $Utf8) -split '\r?\n' | Where-Object { $_ }) -join ' ').Trim()
}
function Wait-OurLauncher([System.Diagnostics.Process]$Proc, [string]$Path, [int]$Seconds) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    if ($Proc.HasExited) { return @{ Up = $false; Code = $Proc.ExitCode; Reason = '' } }
    if (Test-Path -LiteralPath $Path) { try { $obj = [IO.File]::ReadAllText($Path) | ConvertFrom-Json; if ([int]$obj.owner -eq $Proc.Id -and [int]$obj.worker -gt 0) { return @{ Up = $true; Code = 0; Reason = '' } } } catch { } }
    Start-Sleep -Seconds 1
  }
  if ($Proc.HasExited) { return @{ Up = $false; Code = $Proc.ExitCode; Reason = '' } }
  return @{ Up = $false; Code = 1; Reason = 'trial: timeout' }
}

# Chromium --app-id: SHA256(SHA256(manifest id)), first 16 bytes, nibbles mapped to a-p.
function Get-LaojiAppId([string]$ManifestId) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try { $first = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($ManifestId)); $second = $sha.ComputeHash($first) } finally { $sha.Dispose() }
  $out = New-Object System.Text.StringBuilder 32
  for ($i = 0; $i -lt 16; $i++) { $b = [int]$second[$i]; [void]$out.Append([char](97 + (($b -shr 4) -band 15))); [void]$out.Append([char](97 + ($b -band 15))) }
  return $out.ToString()
}
function Get-EdgeExe {
  if (Test-Path Env:\LAOJI_LAUNCH_EDGE) { $forced = [string]$env:LAOJI_LAUNCH_EDGE; if ($forced -and $forced -ne '0' -and (Test-Path -LiteralPath $forced)) { return $forced }; return $null }
  try { $key = Get-Item -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe' -ErrorAction Stop; $registered = [string]$key.GetValue(''); if ($registered -and (Test-Path -LiteralPath $registered)) { return $registered } } catch { }
  foreach ($root in @(${env:ProgramFiles(x86)}, $env:ProgramFiles)) { if (-not $root) { continue }; $candidate = Join-Path $root 'Microsoft\Edge\Application\msedge.exe'; if (Test-Path -LiteralPath $candidate) { return $candidate } }
  return $null
}
function Find-LaojiProfile([string]$AppId) {
  if (-not $AppId) { return $null }
  $userData = $script:EdgeUserData; if (-not $userData) { if (-not $env:LOCALAPPDATA) { return $null }; $userData = Join-Path $env:LOCALAPPDATA 'Microsoft\Edge\User Data' }
  if (-not [IO.Directory]::Exists($userData)) { return $null }
  try { foreach ($dir in [IO.Directory]::EnumerateDirectories($userData)) { $apps = Join-Path $dir 'Web Applications'; if ([IO.Directory]::Exists((Join-Path $apps "Manifest Resources\$AppId")) -or [IO.Directory]::Exists((Join-Path $apps "_crx__$AppId"))) { return [IO.Path]::GetFileName($dir) } } } catch { return $null }
  return $null
}
function Get-LaojiWindowPlan([string]$Url) {
  $manifest = $Url; if ($manifest -notmatch '/$') { $manifest += '/' }
  $appId = ''; try { $appId = Get-LaojiAppId $manifest } catch { $appId = '' }
  $exe = $null; try { $exe = Get-EdgeExe } catch { $exe = $null }
  $edgeProfile = $null; if ($exe -and $appId) { try { $edgeProfile = Find-LaojiProfile $appId } catch { $edgeProfile = $null } }
  $plan = @{ Branch = 'tab'; Exe = ''; Args = @(); AppId = $appId; Profile = ''; Window = "Start-Process $Url" }
  if ($exe -and $edgeProfile) {
    $shown = $edgeProfile; if ($edgeProfile -match '\s') { $shown = '"' + $edgeProfile + '"' }
    $plan.Branch = 'pwa'; $plan.Exe = $exe; $plan.Profile = $edgeProfile; $plan.Args = @("--profile-directory=$edgeProfile", "--app-id=$appId"); $plan.Window = '"' + $exe + '" --profile-directory=' + $shown + ' --app-id=' + $appId
  } elseif ($exe) { $plan.Branch = 'app'; $plan.Exe = $exe; $plan.Args = @("--app=$Url"); $plan.Window = '"' + $exe + '" --app=' + $Url }
  if ($script:EdgeUserData -and $plan.Exe -and $plan.Window) { $flag = '--user-data-dir="' + $script:EdgeUserData + '"'; $plan.Args = @($flag) + @($plan.Args); $head = '"' + $exe + '" '; if ($plan.Window.StartsWith($head)) { $plan.Window = $head + $flag + ' ' + $plan.Window.Substring($head.Length) } }
  return $plan
}
function Write-LaunchPlan {
  $plan = Get-LaojiWindowPlan $script:OpenUrl; $action = $(if ($script:IsDefault) { 'start' } else { 'probe' })
  foreach ($row in @("port: $($script:AppPort)", "health: $($script:HealthUri)", "bridge: $BridgeDir", "worker: $MainWorker", "stack: $($script:StackLabel)", "supabase: $action", "branch: $($plan.Branch)", "window: $($plan.Window)", "app-id: $($plan.AppId)", "trial-argv: $($TrialArgv -join ' ')")) { Write-Output $row }
  if ($plan.Profile) { Write-Output ("profile: " + $plan.Profile) }
  if ($script:EdgeUserData) { Write-Output ("edge-user-data: " + $script:EdgeUserData) }
}
function Open-LaojiWindow([string]$Url) {
  $plan = Get-LaojiWindowPlan $Url
  if ($plan.Branch -eq 'tab') { Show-BrowserFront $Url | Out-Null; return }
  try { $proc = Start-Process -FilePath $plan.Exe -ArgumentList $plan.Args -PassThru; Move-WindowFront $proc | Out-Null } catch { Show-BrowserFront $Url | Out-Null }
}
function Test-LaojiPage([string]$Uri) { $code = Get-LocalCode $Uri 3000; return ($code -ge 200 -and $code -lt 500) }
function Exit-IsolatedStackDown { Exit-TrialFail '隔离栈没有起来。请先让 gate-isodb 把栈拉起。非默认栈只探测，不会拉起数据库。' }

if ($env:LAOJI_TRIAL_LIB -eq '1' -or $MyInvocation.InvocationName -eq '.') { return }

if ($script:PrintPlan -and -not $script:DryRun) { Write-LaunchPlan; exit 0 }
if ($script:DryRun -and $script:AppPort -eq 3001) { Write-LaunchPlan; exit 0 }
if ($script:DryRun) {
  $dryUp = Test-LaojiPage $script:LoginUrl
  Write-LaunchPlan
  if ($dryUp) { Write-Output 'service: up' } else { Write-Output 'service: down' }
  exit 0
}

# Start-Transcript locks its file, so the popup log stays $LaunchLog and the transcript is the sibling.
$TranscriptLog = [IO.Path]::ChangeExtension($LaunchLog, '.transcript.log')
try { Start-Transcript -LiteralPath $TranscriptLog -Append | Out-Null } catch { }

$job = $null
try {
  $script:EnteredMain = $true
  if (Test-LaojiPage $script:LoginUrl) { Open-LaojiWindow $script:OpenUrl; exit 0 }
  if (-not $script:IsDefault -and -not (Test-SupabaseUp)) { Exit-IsolatedStackDown }
  if (-not $Root.StartsWith('D:\', [StringComparison]::OrdinalIgnoreCase)) { Exit-TrialFail 'path: fail' }
  if (-not (Test-Worker915 $MainWorker)) { Exit-TrialFail 'worker: missing #915' }
  & docker info --format '{{.ServerVersion}}' *> $null
  if ($LASTEXITCODE -ne 0) { Exit-TrialFail 'docker: fail' }
  $sb = Find-SupabaseCli
  if (-not $sb) { Exit-TrialFail "supabase-cli: missing $SupabaseCliVersion" }
  if ($script:IsDefault) { $cli = New-CliRoot } else {
    $cli = $script:StackRoot
    if (-not (Test-Path -LiteralPath (Join-Path $cli 'supabase\config.toml'))) { Exit-TrialFail '隔离栈配置不存在。请把 -Stack 指到 gate-isodb 的工作目录。' }
  }
  if (-not (Test-SupabaseUp)) {
    if (-not $script:IsDefault) { Exit-IsolatedStackDown }
    $started = Invoke-NpxOrFail -Exe $sb -ArgLine 'start' -TimeoutSec 180 -Dir $cli
    if ($started.Code -ne 0 -or -not (Test-SupabaseUp)) { Exit-TrialFail 'supabase: fail' }
  }
  $map = @{
    API_URL = 'SUPABASE_URL'
    SUPABASE_URL = 'SUPABASE_URL'
    ANON_KEY = 'SUPABASE_ANON_KEY'
    SUPABASE_ANON_KEY = 'SUPABASE_ANON_KEY'
    SERVICE_ROLE_KEY = 'SUPABASE_SERVICE_ROLE_KEY'
    SUPABASE_SERVICE_ROLE_KEY = 'SUPABASE_SERVICE_ROLE_KEY'
  }
  $statusRun = Invoke-NpxOrFail -Exe $sb -ArgLine 'status -o env' -Dir $cli
  if ($statusRun.Code -ne 0) { Exit-TrialFail 'supabase: fail' }
  $status = @($statusRun.Out)
  foreach ($line in $status) {
    if ($line -match '^(?:export\s+)?(API_URL|SUPABASE_URL|ANON_KEY|SUPABASE_ANON_KEY|SERVICE_ROLE_KEY|SUPABASE_SERVICE_ROLE_KEY)=(.*)$') {
      Set-Item -Path "Env:$($map[$Matches[1]])" -Value $Matches[2].Trim().Trim('"').Trim("'").Trim()
    }
  }
  $env:APP_ENV = 'dev'
  $plan = Get-LaojiWindowPlan $script:OpenUrl
  $packed = @($plan.Args) -join [char]31
  $initText = 'function Get-LocalCode { ' + ${function:Get-LocalCode} + ' }' + "`n" + 'function Test-LaojiPage { ' + ${function:Test-LaojiPage} + ' }' + "`n" + 'function Move-WindowFront { ' + ${function:Move-WindowFront} + ' }' + "`n" + 'function Show-BrowserFront { ' + ${function:Show-BrowserFront} + ' }'
  $init = [scriptblock]::Create($initText)
  $job = Start-Job -InitializationScript $init -ScriptBlock {
    param($login, $openUrl, $branch, $exe, $packed)
    $deadline = (Get-Date).AddMinutes(3)
    while ((Get-Date) -lt $deadline) {
      if (Test-LaojiPage $login) {
        if ($branch -eq 'tab') { Show-BrowserFront $openUrl | Out-Null }
        else { Start-Process -FilePath $exe -ArgumentList @($packed -split [char]31 | Where-Object { $_ }) | Out-Null }
        break
      }
      Start-Sleep -Seconds 1
    }
  } -ArgumentList $script:LoginUrl, $script:OpenUrl, $plan.Branch, $plan.Exe, $packed
  Set-Location $Web
  $ErrorActionPreference = 'Continue'
  Clear-TrialBaseUrl
  $proc = Start-TrialNode
  $ErrorActionPreference = 'Stop'
  $got = Wait-OurLauncher $proc $LauncherPath 180
  $code = $got.Code
  if (-not $got.Up) {
    if ($null -eq $code) { $code = 1 }
    Stop-Job $job -ErrorAction SilentlyContinue; Remove-Job $job -Force -ErrorAction SilentlyContinue
    $reason = $got.Reason; if (-not $reason) { $reason = Read-TrialOut }; if (-not $reason) { $reason = 'trial: fail' }
    Exit-TrialFail $reason
  }
  $sw = Switch-TrialWorker -Path $LauncherPath -OwnerPid $proc.Id -Bundled $BundledWorker -Main $MainWorker -Log $BridgeLog
  if (-not $sw.Ok) { Stop-Job $job -ErrorAction SilentlyContinue; Remove-Job $job -Force -ErrorAction SilentlyContinue; Exit-TrialFail (Get-SwitchFailText $sw.Reason) }
  Wait-Job $job -Timeout 30 | Out-Null
  if ((Get-Job $job.Id).State -eq 'Completed') { Remove-Job $job -Force -ErrorAction SilentlyContinue }
  $proc.WaitForExit()
  $code = $proc.ExitCode
  if ($null -eq $code) { $code = 0 }
  $startedIds = @($sw.Started)
  if ($startedIds.Count -gt 0 -and (Test-Path -LiteralPath $LauncherPath)) {
    try {
      $cur = [IO.File]::ReadAllText($LauncherPath) | ConvertFrom-Json
      $wid = [int]$startedIds[-1]
      if ([int]$cur.worker -eq $wid) { End-OwnedPid $wid | Out-Null }
    } catch { }
  }
  if ($code -ne 0) { Exit-TrialFail 'trial: exit' }
  exit $code
} catch {
  if ($job) {
    Stop-Job $job -ErrorAction SilentlyContinue
    Remove-Job $job -Force -ErrorAction SilentlyContinue
  }
  $msg = $_.Exception.Message
  if (-not $msg) { $msg = "$_" }
  Exit-TrialFail ("launcher: fail " + $msg)
} finally {
  Show-TrialNodeHost
  try { Stop-Transcript | Out-Null } catch { }
}
