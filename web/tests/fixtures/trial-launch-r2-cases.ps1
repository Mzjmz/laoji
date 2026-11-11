param(
  [Parameter(Mandatory = $true)][string]$Repo,
  [Parameter(Mandatory = $true)][string]$Work,
  [string]$Mode = 'all'
)
$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $Work)) { New-Item -ItemType Directory -Force -Path $Work | Out-Null }
$env:LAOJI_TRIAL_LIB = '1'
if ($Mode -eq 'deny-env') { $env:LAOJI_TRIAL_DENY_PIDS = '30012,32668' } else { Remove-Item Env:LAOJI_TRIAL_DENY_PIDS -ErrorAction SilentlyContinue }
$suffix = $(if ($Mode -eq 'npx') { 'npx' } elseif ($Mode -eq 'sb') { 'sb' } else { '' })
$log = Join-Path $Work $(if ($suffix) { "$suffix.log" } else { 'trial-launch.log' })
$popup = Join-Path $Work $(if ($suffix) { "$suffix-popup.txt" } else { 'popup.txt' })
$env:LAOJI_TRIAL_LOG = $log
$env:LAOJI_TRIAL_POPUP_FILE = $popup
$launcher = Join-Path $Repo 'scripts\local\laoji-trial.ps1'
if ($Mode -eq 'deny-param') { . $launcher -DenyPids @(30012, 32668) } else { . $launcher }
if ($script:EnteredMain) { throw 'main ran' }
if ($Mode -eq 'deny-env') {
  if ((@($DenyPids) -join ',') -ne '30012,32668') { [Environment]::Exit(2) }
  [Environment]::Exit(0)
}
if ($Mode -eq 'deny-param') {
  if ((@($DenyPids) -join ',') -ne '30012,32668') { [Environment]::Exit(3) }
  [Environment]::Exit(0)
}

if ($Mode -eq 'npx') {
  $node = (Get-Command node).Source
  $hang = Join-Path $Repo 'web\tests\fixtures\trial-launch-hang.mjs'
  $by = Start-Process -FilePath $node -ArgumentList $hang -WindowStyle Hidden -PassThru
  [IO.File]::WriteAllText((Join-Path $Work 'bystander.txt'), "$($by.Id)")
  $got = Invoke-Bounded -Exe $node -ArgLine $hang -TimeoutSec 1
  $byAlive = Test-PidAlive ([int]$by.Id)
  $hungDead = -not (Test-PidAlive ([int]$got.Pid))
  if (-not $got.TimedOut -or -not $got.Killed -or -not $byAlive -or -not $hungDead) { exit 2 }
  Exit-TrialFail 'npx: timeout'
}

# Fixture stands in for a hung supabase CLI. TimeoutSec 2 must finish well under the 60s default.
if ($Mode -eq 'sb') {
  $node = (Get-Command node).Source
  $hang = Join-Path $Repo 'web\tests\fixtures\trial-launch-hang.mjs'
  Invoke-NpxOrFail -Exe $node -ArgLine $hang -TimeoutSec 2 -Dir $Work
  [Environment]::Exit(4)
}

$script:realPids = @()
try {
  $launchTemp = 'D:\codeSpace\BigModel\laoji\tmp\trial-launch\temp'
  $launchSb = 'D:\codeSpace\BigModel\laoji\tmp\trial-launch\sb'
  if ($env:TEMP -ne $launchTemp -or $env:TMP -ne $launchTemp -or $TrialSb -ne $launchSb) { throw 'launch paths' }
  foreach ($p in @($env:TEMP, $env:TMP, $TrialSb)) {
    if ($p.StartsWith('C:', [StringComparison]::OrdinalIgnoreCase)) { throw 'c path' }
    if (-not (Test-Path -LiteralPath $p)) { throw 'path missing' }
  }
  if (@($DenyPids).Count -ne 0) { throw 'deny default' }
  $src = [IO.File]::ReadAllText($launcher, $Utf8)
  if ($src -match 'setx' -or $src -match 'fx-trial-launcher-sb' -or $src -notlike '*Exit-TrialFail (Get-SwitchFailText $sw.Reason)*') { throw 'launcher text' }
  $cwdDir = Join-Path $Work 'cli-root'
  New-Item -ItemType Directory -Force -Path $cwdDir | Out-Null
  $node = (Get-Command node).Source
  $js = Invoke-NpxOrFail -Exe $node -ArgLine (Join-Path $Repo 'web\tests\fixtures\trial-launch-cwd.mjs') -TimeoutSec 10 -Dir $cwdDir
  $cmd = Invoke-NpxOrFail -Exe (Join-Path $Repo 'web\tests\fixtures\trial-launch-cwd.cmd') -ArgLine 'status -o env' -TimeoutSec 10 -Dir $cwdDir
  $jsOut = ((@($js.Out) | Where-Object { $_ }) -join '').Trim().TrimEnd('\')
  $cmdOut = ((@($cmd.Out) | Where-Object { $_ }) -join '').Trim().TrimEnd('\')
  if ($js.Code -ne 0 -or $cmd.Code -ne 0 -or $jsOut.ToLower() -ne $cwdDir.ToLower() -or $cmdOut.ToLower() -ne $cwdDir.ToLower()) {
    throw "cwd $jsOut | $cmdOut | $($js.Code) | $($cmd.Code)"
  }

  Write-TrialFail '端口失败：中文'
  $popupText = [IO.File]::ReadAllText($popup, $Utf8).Trim()
  $logText = [IO.File]::ReadAllText($log, $Utf8)
  $last = @($logText -split '\r?\n' | Where-Object { $_ })[-1]
  if ($popupText -ne $last -or $popupText -notlike '*端口失败：中文*') { throw 'popup utf8' }

  $job = Start-Job -ScriptBlock { Start-Sleep -Seconds 60 }
  $threw = $false
  $native = $null
  try { $native = Invoke-NativeContinue 'echo NEXT-STDERR 1>&2 & exit /b 0' } catch { $threw = $true; Stop-Job $job }
  $state = $job.State
  Stop-Job $job -ErrorAction SilentlyContinue
  Remove-Job $job -Force -ErrorAction SilentlyContinue
  if ($threw -or $native.Code -ne 0 -or $state -ne 'Running' -or (($native.Out -join ' ') -notlike '*NEXT-STDERR*')) {
    throw 'stderr success'
  }

  $env:LAOJI_TRIAL_ENV_PROBE = 'probe-ok'
  $self = Read-ProcessEnvMap -ProcId $PID
  if ($self['LAOJI_TRIAL_ENV_PROBE'] -ne 'probe-ok') { throw 'peb' }
  $front = Move-WindowFront ([Diagnostics.Process]::GetProcessById($PID))
  if ($front -isnot [bool]) { throw 'front' }

  $env:XAI_BASE_URL = 'https://example.invalid/xai'
  $env:OPENAI_BASE_URL = 'https://example.invalid/openai'
  $env:DEEPSEEK_BASE_URL = 'https://example.invalid/deepseek'
  $keptKey = 'fixture-not-a-key'
  $env:XAI_API_KEY = $keptKey
  $map = @{ XAI_BASE_URL = $env:XAI_BASE_URL; OPENAI_BASE_URL = $env:OPENAI_BASE_URL; DEEPSEEK_BASE_URL = $env:DEEPSEEK_BASE_URL; XAI_API_KEY = $keptKey }
  Clear-TrialBaseUrl $map
  if ($env:XAI_BASE_URL -or $env:OPENAI_BASE_URL -or $env:DEEPSEEK_BASE_URL -or $map.ContainsKey('XAI_BASE_URL') -or $map.ContainsKey('OPENAI_BASE_URL') -or $map.ContainsKey('DEEPSEEK_BASE_URL')) { throw 'baseurl' }
  if ($env:XAI_API_KEY -ne $keptKey -or $map['XAI_API_KEY'] -ne $keptKey) { throw 'key kept' }
  Remove-Item Env:XAI_API_KEY -ErrorAction SilentlyContinue

  $bundled = 'D:\fixture\tools\bridge-worker\worker.mjs'
  $goodCmd = "node.exe $bundled"
  $token = 'fixture-bridge-token-value'
  function New-BridgeEnv([hashtable]$Extra) {
    $map = @{
      APP_ENV = 'dev'; AUTH_USE_SUPABASE_OTP = 'true'; PREP_REPO = 'supabase'; PPT_REPO = 'supabase'
      NEXT_PUBLIC_API_MOCKING = ''; LLM_PROVIDER = 'bridge'; EMBEDDING_PROVIDER = 'mock'
      LLM_BRIDGE_URL = 'http://127.0.0.1:3001'; LLM_BRIDGE_TOKEN = $token
      BRIDGE_DEV_SLOTS = '6'; BRIDGE_WT_DIR = $BridgeDir
    }
    if ($Extra) { foreach ($key in $Extra.Keys) { $map[$key] = $Extra[$key] } }
    return $map
  }
  function New-Launch([string]$File, [int]$Owner, [int]$Worker) {
    [IO.File]::WriteAllText($File, ('{"owner":' + $Owner + ',"next":22,"worker":' + $Worker + ',"note":"keep"}' + "`n"), $Utf8)
  }
  function Assert-NoEnd($Result, [string]$Why) {
    if ($Result.Ok -or @($Result.Ended).Count -ne 0 -or @($Result.Started).Count -ne 0) { throw $Why }
  }
  $endNone = { param($Id) throw 'end called' }
  $aliveNo = { param($Id) return $false }
  $startNo = { param($Map, $File) throw 'start called' }

  $mis = Join-Path $Work 'mismatch.json'
  New-Launch $mis 11 33
  $sw = Switch-TrialWorker -Path $mis -OwnerPid 11 -Bundled $bundled -Main $launcher -Log $log -IdleSeconds 1 -ExitSeconds 1 -CommandOf { param($Id) 'D:\other\tools\bridge-worker\worker.mjs' } -EnvOf { param($Id) $null } -EndPid $endNone -Alive $aliveNo -StartWorker $startNo
  if ($sw.Reason -ne 'worker: pid') { throw 'mismatch reason' }
  Assert-NoEnd $sw 'mismatch end'
  $ownerFile = [IO.File]::ReadAllText($mis)
  if ($ownerFile -notlike '*"worker":33*') { throw 'mismatch rewrote' }

  $own = Join-Path $Work 'owner.json'
  New-Launch $own 99 33
  $sw = Switch-TrialWorker -Path $own -OwnerPid 11 -Bundled $bundled -Main $launcher -Log $log -IdleSeconds 1 -ExitSeconds 1 -CommandOf { param($Id) $goodCmd } -EnvOf { param($Id) $null } -EndPid $endNone -Alive $aliveNo -StartWorker $startNo
  if ($sw.Reason -ne 'worker: owner') { throw 'owner reason' }
  Assert-NoEnd $sw 'owner end'

  $empty = Join-Path $Work 'empty-deny.json'
  New-Launch $empty 11 30012
  $sw = Switch-TrialWorker -Path $empty -OwnerPid 11 -Bundled $bundled -Main $launcher -Log $log -IdleSeconds 1 -ExitSeconds 1 -CommandOf { param($Id) 'D:\other\tools\bridge-worker\worker.mjs' } -EnvOf { param($Id) $null } -EndPid $endNone -Alive $aliveNo -StartWorker $startNo
  if ($sw.Reason -ne 'worker: pid') { throw "empty deny $($sw.Reason)" }
  Assert-NoEnd $sw 'empty deny end'

  $deny = Join-Path $Work 'deny.json'
  New-Launch $deny 11 30012
  $DenyPids = @(30012)
  $sw = Switch-TrialWorker -Path $deny -OwnerPid 11 -Bundled $bundled -Main $launcher -Log $log -IdleSeconds 1 -ExitSeconds 1 -CommandOf { param($Id) $goodCmd } -EnvOf { param($Id) $null } -EndPid $endNone -Alive $aliveNo -StartWorker $startNo
  if ($sw.Reason -ne 'worker: deny') { throw 'deny reason' }
  Assert-NoEnd $sw 'deny end'
  $DenyPids = @()

  $grok = Join-Path $Work 'grok.json'
  New-Launch $grok 11 33
  $sw = Switch-TrialWorker -Path $grok -OwnerPid 11 -Bundled $bundled -Main $launcher -Log $log -IdleSeconds 1 -ExitSeconds 1 -CommandOf { param($Id) "grok.exe $bundled" } -EnvOf { param($Id) $null } -EndPid $endNone -Alive $aliveNo -StartWorker $startNo
  if ($sw.Reason -ne 'worker: pid') { throw 'grok reason' }
  Assert-NoEnd $sw 'grok end'

  $bad = Join-Path $Work 'bad-worker.mjs'
  [IO.File]::WriteAllText($bad, "function defaultSlotsBusy() { return tasklist(); }`n", $Utf8)
  $badLaunch = Join-Path $Work 'bad.json'
  New-Launch $badLaunch 11 33
  $sw = Switch-TrialWorker -Path $badLaunch -OwnerPid 11 -Bundled $bundled -Main $bad -Log $log -IdleSeconds 1 -ExitSeconds 1 -CommandOf { param($Id) $goodCmd } -EnvOf { param($Id) @{} } -EndPid $endNone -Alive $aliveNo -StartWorker $startNo
  if ($sw.Reason -ne 'worker: missing #915') { throw '915 reason' }
  Assert-NoEnd $sw '915 end'

  $events = New-Object System.Collections.Generic.List[string]
  $script:release = $false
  $script:polls = 0
  $delay = Join-Path $Work 'delay.json'
  $delayLog = Join-Path $Work 'delay-bridge.log'
  New-Launch $delay 11 4444
  $sw = Switch-TrialWorker -Path $delay -OwnerPid 11 -Bundled $bundled -Main (Join-Path $Repo 'web\tests\fixtures\trial-launch-worker.mjs') -Log $delayLog -IdleSeconds 3 -ExitSeconds 3 -CommandOf { param($Id) $goodCmd } -EnvOf { param($Id) New-BridgeEnv } -EndPid { param($Id) $events.Add('end') | Out-Null; $script:release = $true } -Alive {
    param($Id)
    if ($Id -eq 4444) {
      if ($script:release) { $script:polls += 1 }
      return -not ($script:release -and $script:polls -ge 2)
    }
    return $true
  } -StartWorker {
    param($Map, $File)
    $events.Add('start') | Out-Null
    if ($Map['LLM_BRIDGE_TOKEN'] -ne 'fixture-bridge-token-value' -or $Map['LLM_PROVIDER'] -ne 'bridge') { throw 'env map' }
    [IO.File]::AppendAllText($delayLog, '{"job_id":null,"status":"idle"}' + "`n", $Utf8)
    return 501
  }
  if (-not $sw.Ok) { throw ("delay " + [string]$sw.Reason) }
  $order = $events -join ','
  if ($order -ne 'end,start') { throw "order $order" }
  $kept = [IO.File]::ReadAllText($delay) | ConvertFrom-Json
  if ([int]$kept.owner -ne 11 -or [int]$kept.next -ne 22 -or [int]$kept.worker -ne 501 -or $kept.note -ne 'keep') { throw 'launcher fields' }
  if (Test-Path ($delay + '.tmp')) { throw 'temp left' }
  Get-ChildItem -LiteralPath $Work -Filter ($delay.Substring($delay.LastIndexOf('\')) + '*tmp') -ErrorAction SilentlyContinue | Out-Null

  $idleLog = Join-Path $Work 'idle-bridge.log'
  [IO.File]::WriteAllText($idleLog, '{"job_id":null,"status":"idle"}' + "`n", $Utf8)
  $idleLaunch = Join-Path $Work 'idle.json'
  New-Launch $idleLaunch 11 33
  $script:idleStarts = 0
  $sw = Switch-TrialWorker -Path $idleLaunch -OwnerPid 11 -Bundled $bundled -Main (Join-Path $Repo 'web\tests\fixtures\trial-launch-worker.mjs') -Log $idleLog -IdleSeconds 1 -ExitSeconds 2 -CommandOf { param($Id) $goodCmd } -EnvOf { param($Id) New-BridgeEnv } -EndPid { param($Id) } -Alive { param($Id) if ($Id -eq 33) { return $false }; return $true } -StartWorker { param($Map, $File) $script:idleStarts += 1; return 777 }
  if ($sw.Reason -ne 'worker: idle' -or $script:idleStarts -ne 1 -or @($sw.Started).Count -ne 1) { throw 'idle timeout' }
  $idleLine = @([IO.File]::ReadAllText($log, $Utf8) -split '\r?\n' | Where-Object { $_ })[-1]
  $idlePopup = [IO.File]::ReadAllText($popup, $Utf8).Trim()
  if ($idleLine -notlike '*worker: idle*' -or $idlePopup -ne $idleLine) { throw 'idle popup' }
  $down = Get-SwitchFailText 'worker: idle'
  if ($down -ne '3001 仍开着、没有 worker 在跑（worker: idle）') { throw 'down text' }
  Write-TrialFail $down
  $downPopup = [IO.File]::ReadAllText($popup, $Utf8).Trim()
  $downLast = @([IO.File]::ReadAllText($log, $Utf8) -split '\r?\n' | Where-Object { $_ })[-1]
  if ($downPopup -ne $downLast -or $downPopup -notlike '*3001 仍开着、没有 worker 在跑（worker: idle）*') { throw 'down popup' }

  $proof = Join-Path $Work 'proof.json'
  $spawnLog = Join-Path $Work 'spawn-bridge.log'
  $spawnLaunch = Join-Path $Work 'spawn.json'
  New-Launch $spawnLaunch 11 33
  $worker = Join-Path $Repo 'web\tests\fixtures\trial-launch-worker.mjs'
  $sw = Switch-TrialWorker -Path $spawnLaunch -OwnerPid 11 -Bundled $bundled -Main $worker -Log $spawnLog -IdleSeconds 5 -ExitSeconds 2 -CommandOf { param($Id) $goodCmd } -EnvOf { param($Id) (New-BridgeEnv @{ LAOJI_TRIAL_FIXTURE_OUT = $proof; LAOJI_TRIAL_FIXTURE_LOG = $spawnLog; XAI_BASE_URL = 'https://example.invalid/xai'; OPENAI_BASE_URL = 'https://example.invalid/openai'; DEEPSEEK_BASE_URL = 'https://example.invalid/deepseek'; XAI_API_KEY = 'fixture-not-a-key' }) } -EndPid { param($Id) } -Alive {
    param($Id)
    if ($Id -eq 33) { return $false }
    return (Test-PidAlive $Id)
  } -StartWorker {
    param($Map, $File)
    $id = Start-MainWorker $Map $File
    if ($id -gt 0) { $script:realPids += $id }
    return $id
  }
  if (-not $sw.Ok) { throw "spawn $($sw.Reason)" }
  $spawnPid = [int]$sw.Started[-1]
  $deadline = (Get-Date).AddSeconds(5)
  while (-not (Test-Path -LiteralPath $proof) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 100 }
  if (-not (Test-Path -LiteralPath $proof)) { throw 'spawn proof' }
  $raw = [IO.File]::ReadAllText($proof, $Utf8)
  if ($raw.Contains('fixture-bridge-token-value')) { throw 'token leaked' }
  $proofObj = $raw | ConvertFrom-Json
  if ($proofObj.provider -ne 'bridge' -or $proofObj.app -ne 'dev' -or $proofObj.token -ne 'set' -or $proofObj.embed -ne 'mock' -or $proofObj.wt -ne $BridgeDir -or $proofObj.mocking -ne '' -or $proofObj.base -ne '' -or $proofObj.key -ne 'set') {
    throw 'spawn env'
  }
  $workerTemp = 'D:\codeSpace\BigModel\laoji\tmp\trial-worker\temp'
  if ($proofObj.temp -ne $workerTemp -or $proofObj.tmp -ne $workerTemp) { throw "worker temp $($proofObj.temp) $($proofObj.tmp)" }
  if ($proofObj.temp.StartsWith('C:') -or $proofObj.tmp.StartsWith('C:')) { throw 'worker temp c' }
  if (-not (Test-Path -LiteralPath $workerTemp) -or $env:TEMP -eq $workerTemp) { throw 'worker temp dir' }
  $saved = [IO.File]::ReadAllText($spawnLaunch) | ConvertFrom-Json
  if ([int]$saved.owner -ne 11 -or [int]$saved.next -ne 22 -or [int]$saved.worker -ne $spawnPid -or $saved.note -ne 'keep') { throw 'spawn launcher' }

  $fullLog = [IO.File]::ReadAllText($log, $Utf8)
  if ($fullLog.Contains('fixture-bridge-token-value')) { throw 'log leaked' }

  . (Join-Path $Repo 'scripts\local\open-mailpit.ps1')
  if ($script:EnteredMain) { throw 'mail main' }

  # -Wait plus redirected stdio deadlocks on PS 5.1 after the child has already exited.
  $arg = '-NoProfile -ExecutionPolicy Bypass -File "' + $PSCommandPath + '" -Repo "' + $Repo + '" -Work "' + $Work + '" -Mode npx'
  $npx = Start-Process -FilePath 'powershell.exe' -ArgumentList $arg -PassThru -WindowStyle Hidden
  if (-not $npx.WaitForExit(20000)) {
    try { if ($npx.Id -gt 0 -and $DenyPids -notcontains [int]$npx.Id) { $npx.Kill() } } catch { }
    try { [void]$npx.WaitForExit(3000) } catch { }
  }
  $byFile = Join-Path $Work 'bystander.txt'
  if (Test-Path -LiteralPath $byFile) {
    $byId = [int]([IO.File]::ReadAllText($byFile).Trim())
    $byStill = Test-PidAlive $byId
    if ($byStill) { End-OwnedPid $byId | Out-Null }
  } else { $byStill = $false }
  if ($npx.ExitCode -ne 1 -or -not $byStill) { throw "npx $($npx.ExitCode)" }
  $npxPopup = [IO.File]::ReadAllText((Join-Path $Work 'npx-popup.txt'), $Utf8)
  $npxLog = [IO.File]::ReadAllText((Join-Path $Work 'npx.log'), $Utf8)
  if ($npxPopup -notlike '*npx: timeout*' -or $npxLog -notlike '*npx: timeout*') { throw 'npx log' }

  function Invoke-CaseMode([string]$Kind) {
    $arg = '-NoProfile -ExecutionPolicy Bypass -File "' + $PSCommandPath + '" -Repo "' + $Repo + '" -Work "' + $Work + '" -Mode ' + $Kind
    $proc = Start-Process -FilePath 'powershell.exe' -ArgumentList $arg -PassThru -WindowStyle Hidden
    $clock = [Diagnostics.Stopwatch]::StartNew()
    if (-not $proc.WaitForExit(20000)) {
      try { if ($proc.Id -gt 0 -and $DenyPids -notcontains [int]$proc.Id) { $proc.Kill() } } catch { }
      try { [void]$proc.WaitForExit(3000) } catch { }
      throw "$Kind hung"
    }
    $clock.Stop()
    return @{ Code = $proc.ExitCode; Seconds = $clock.Elapsed.TotalSeconds }
  }
  $denyEnv = Invoke-CaseMode 'deny-env'
  if ($denyEnv.Code -ne 0) { throw "deny env $($denyEnv.Code)" }
  $denyParam = Invoke-CaseMode 'deny-param'
  if ($denyParam.Code -ne 0) { throw "deny param $($denyParam.Code)" }
  $sbRun = Invoke-CaseMode 'sb'
  if ($null -eq $sbRun.Code -or $sbRun.Code -eq 0 -or $sbRun.Seconds -gt 60) { throw "sb $($sbRun.Code) $($sbRun.Seconds)" }
  $sbPopup = [IO.File]::ReadAllText((Join-Path $Work 'sb-popup.txt'), $Utf8)
  $sbLog = [IO.File]::ReadAllText((Join-Path $Work 'sb.log'), $Utf8)
  if ($sbPopup -notlike '*npx: timeout*' -or $sbLog -notlike '*npx: timeout*') { throw 'sb log' }

  [IO.File]::WriteAllText((Join-Path $Work 'result.json'), '{"ok":true}', $Utf8)
} finally {
  foreach ($id in @($script:realPids)) {
    if ($id -gt 0 -and (Test-PidAlive ([int]$id))) { End-OwnedPid ([int]$id) | Out-Null }
  }
}
# powershell.exe -File on 5.1 can ignore `exit 0` and keep another native code.
[Environment]::Exit(0)
