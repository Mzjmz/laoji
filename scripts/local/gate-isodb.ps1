# One empty Supabase stack per merge gate. PowerShell 5.1.
# Stdout is key names and the API port. Native stderr is not an error action.
param(
  [switch]$Up,
  [switch]$Down,
  [Parameter(Mandatory = $true)][string]$Name
)

$ProgressPreference = 'SilentlyContinue'
$ErrorActionPreference = 'Continue'

$Cli = 'D:\developSoftware\nodeJs24\node_cache\_npx\91eb58246759989d\node_modules\supabase\dist\supabase.js'
$Root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$Work = Join-Path (Join-Path $env:TEMP 'gate-isodb') $Name
$projectId = 'gate-' + $Name

function Fail([string]$Message) {
  [Console]::Error.WriteLine("gate-isodb: $Message")
  exit 1
}

function Invoke-GateCli([string]$Cwd, [string[]]$CliArgs) {
  $nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if (-not $nodeCmd) { $nodeCmd = Get-Command node -ErrorAction SilentlyContinue }
  if (-not $nodeCmd) { Fail 'node missing' }
  if (-not (Test-Path -LiteralPath $Cli)) { Fail 'cli missing' }
  $dir = $Cwd
  if (-not (Test-Path -LiteralPath $dir)) { $dir = $env:TEMP }
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $nodeCmd.Source
  $psi.WorkingDirectory = $dir
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  if ($psi.EnvironmentVariables.ContainsKey('FORCE_COLOR')) { $psi.EnvironmentVariables['FORCE_COLOR'] = '0' }
  $quoted = New-Object System.Collections.Generic.List[string]
  $quoted.Add('"' + $Cli + '"')
  foreach ($arg in $CliArgs) {
    if ($arg -match '[\s"]') { $quoted.Add('"' + ($arg.Replace('"', '\"')) + '"') } else { $quoted.Add($arg) }
  }
  $psi.Arguments = [string]::Join(' ', $quoted.ToArray())
  $proc = New-Object System.Diagnostics.Process
  $proc.StartInfo = $psi
  try { [void]$proc.Start() } catch { Fail 'spawn failed' }
  $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
  $stderrTask = $proc.StandardError.ReadToEndAsync()
  [void]$proc.WaitForExit()
  if (Test-Path -LiteralPath $Work) {
    $enc = New-Object System.Text.UTF8Encoding $false
    [IO.File]::WriteAllText((Join-Path $Work 'cli.err'), $stderrTask.Result, $enc)
  }
  return @{ Code = $proc.ExitCode; Out = $stdoutTask.Result; Err = $stderrTask.Result }
}

function Stop-GateProject {
  $cwd = $env:TEMP
  $cliArgs = @('stop', '--project-id', $projectId, '--no-backup', '--yes')
  if (Test-Path -LiteralPath (Join-Path $Work 'supabase\config.toml')) {
    $cwd = $Work
    $cliArgs += @('--workdir', $Work)
  }
  $result = Invoke-GateCli $cwd $cliArgs
  return $result.Code
}

function Get-FreePorts([int]$Count) {
  $busy = @{}
  foreach ($listener in [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()) {
    $busy[[int]$listener.Port] = $true
  }
  $found = @()
  $port = 56100
  while ($found.Count -lt $Count -and $port -le 56999) {
    if (-not $busy.ContainsKey($port)) { $found += $port }
    $port++
  }
  if ($found.Count -lt $Count) { Fail 'no free ports' }
  return ,$found
}

function Write-GateConfig([int[]]$Ports) {
  $assign = @{
    'api|port' = $Ports[0]; 'db|port' = $Ports[1]; 'db|shadow_port' = $Ports[2]
    'db.pooler|port' = $Ports[3]; 'studio|port' = $Ports[4]; 'analytics|port' = $Ports[5]
  }
  $path = Join-Path $Work 'supabase\config.toml'
  $text = [IO.File]::ReadAllText($path)
  $text = [regex]::Replace($text, "(?s)\r?\n\[inbucket\].*?(?=\r?\n\[|\s*$)", "`n")
  $lines = New-Object System.Collections.Generic.List[string]
  $section = ''
  $sawVector = $false
  $sawInspector = $false
  foreach ($line in ($text -split '\r?\n', -1)) {
    if ($line -match '^\[(.+)\]\s*$') {
      if ($section -eq 'analytics' -and -not $sawVector) { $lines.Add('vector_port = ' + $Ports[6]) }
      if ($section -eq 'edge_runtime' -and -not $sawInspector) { $lines.Add('inspector_port = ' + $Ports[7]) }
      $section = $Matches[1]
      $lines.Add($line)
      continue
    }
    if ($line -match '^\s*project_id\s*=') { $lines.Add('project_id = "' + $projectId + '"'); continue }
    if ($line -match '^\s*(port|shadow_port|vector_port|inspector_port)\s*=\s*\d+\s*$') {
      $key = $section + '|' + $Matches[1]
      if ($assign.ContainsKey($key)) { $lines.Add($Matches[1] + ' = ' + $assign[$key]); continue }
      if ($section -eq 'analytics' -and $Matches[1] -eq 'vector_port') { $sawVector = $true; $lines.Add('vector_port = ' + $Ports[6]); continue }
      if ($section -eq 'edge_runtime' -and $Matches[1] -eq 'inspector_port') { $sawInspector = $true; $lines.Add('inspector_port = ' + $Ports[7]); continue }
    }
    $lines.Add($line)
  }
  if ($section -eq 'analytics' -and -not $sawVector) { $lines.Add('vector_port = ' + $Ports[6]) }
  if ($section -eq 'edge_runtime' -and -not $sawInspector) { $lines.Add('inspector_port = ' + $Ports[7]) }
  $lines.Add('[local_smtp]')
  $lines.Add('enabled = true')
  $lines.Add('port = ' + $Ports[8])
  $lines.Add('smtp_port = ' + $Ports[9])
  $lines.Add('pop3_port = ' + $Ports[10])
  $lines.Add('[auth.email.template.magic_link]'); $lines.Add('subject = "' + [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('55m75b2V6aqM6K+B56CB')) + '"'); $lines.Add('content_path = "./supabase/templates/magic_link.html"')
  $utf8 = New-Object System.Text.UTF8Encoding $false
  [IO.File]::WriteAllText($path, (($lines.ToArray()) -join "`n").TrimEnd() + "`n", $utf8)
  $written = [IO.File]::ReadAllText($path)
  foreach ($hit in [regex]::Matches($written, '(?m)^(port|shadow_port|smtp_port|pop3_port|vector_port|inspector_port)\s*=\s*(\d+)\s*$')) {
    $n = [int]$hit.Groups[2].Value
    if ($n -lt 56100 -or $n -gt 56999) { Fail 'port map' }
  }
}

function Read-StatusMap([string]$Text) {
  $clean = [regex]::Replace($Text, ([char]27 + '\[[0-9;]*m'), '')
  $map = @{}
  foreach ($line in ($clean -split '\r?\n')) {
    if ($line -match '^([A-Z0-9_]+)="(.*)"\s*$') { $map[$Matches[1]] = $Matches[2] }
    elseif ($line -match '^([A-Z0-9_]+)=(.*)$') { $map[$Matches[1]] = $Matches[2].Trim('"') }
  }
  return $map
}

function Get-MigrationCount {
  $container = 'supabase_db_' + $projectId
  $raw = & docker exec $container psql -U postgres -d postgres -tAc "select count(*) from supabase_migrations.schema_migrations" 2>$null
  if ($LASTEXITCODE -ne 0) { return -1 }
  $n = 0
  if (-not [int]::TryParse((($raw | Out-String).Trim()), [ref]$n)) { return -1 }
  return $n
}

if ($Up -eq $Down) { Fail 'choose -Up or -Down' }
if ($Name -notmatch '^[a-z0-9]([a-z0-9-]{0,30})?$') { Fail 'bad name' }

if ($Down) {
  $code = Stop-GateProject
  if (Test-Path -LiteralPath $Work) { Remove-Item -LiteralPath $Work -Recurse -Force -ErrorAction SilentlyContinue }
  if (Test-Path -LiteralPath $Work) { Fail 'remove failed' }
  if ($code -ne 0) { Fail 'stop failed' }
  exit 0
}

$stopped = Stop-GateProject
if ($stopped -ne 0) { Fail 'stop failed' }
if (Test-Path -LiteralPath $Work) { Remove-Item -LiteralPath $Work -Recurse -Force -ErrorAction SilentlyContinue }
if (Test-Path -LiteralPath $Work) { Fail 'remove failed' }
New-Item -ItemType Directory -Path (Join-Path $Work 'supabase') -Force | Out-Null
& robocopy (Join-Path $Root 'supabase') (Join-Path $Work 'supabase') /E /XD .temp /NFL /NDL /NJH /NJS /nc /ns /np | Out-Null
if ($LASTEXITCODE -ge 8) { Fail 'copy failed' }
$ports = Get-FreePorts 11
Write-GateConfig $ports
$cfgText = [IO.File]::ReadAllText((Join-Path $Work 'supabase\config.toml'))
if ($cfgText -notlike ('*project_id = "' + $projectId + '"*')) { Fail 'config' }
$utf8 = New-Object System.Text.UTF8Encoding $false
[IO.File]::WriteAllText((Join-Path $Work '.gitignore'), ".env*`n", $utf8)
New-Item -ItemType Directory -Path (Join-Path $Work 'supabase\templates') -Force | Out-Null; [IO.File]::WriteAllText((Join-Path $Work 'supabase\templates\magic_link.html'), ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('PGgyPueZu+W9lemqjOivgeeggTwvaDI+PHA+5L2g55qE6aqM6K+B56CB77yaPHN0cm9uZz57eyAuVG9rZW4gfX08L3N0cm9uZz48L3A+PHA+MTAg5YiG6ZKf5YaF5pyJ5pWI44CCPC9wPg=='))), $utf8)

$started = Invoke-GateCli $Work @('start', '--yes', '--workdir', $Work)
if ($started.Code -ne 0) { [void](Stop-GateProject); Fail 'start failed' }
$status = Invoke-GateCli $Work @('status', '-o', 'env', '--workdir', $Work)
if ($status.Code -ne 0) { [void](Stop-GateProject); Fail 'status failed' }
$map = Read-StatusMap $status.Out
$api = $map['API_URL']
$anon = $map['ANON_KEY']
$service = $map['SERVICE_ROLE_KEY']
$uri = $null
$ok = $api -and $anon -and $service -and $api -notmatch '[\r\n]' -and $anon -notmatch '[\r\n]' -and $service -notmatch '[\r\n]'
if ($ok) { try { $uri = [Uri]$api } catch { $ok = $false } }
if (-not $ok -or -not $uri -or $uri.Scheme -ne 'http' -or ($uri.Host -ne '127.0.0.1' -and $uri.Host -ne 'localhost' -and $uri.Host -ne '::1')) {
  [void](Stop-GateProject); Fail 'env incomplete'
}
if ($uri.Port -ne $ports[0] -or $uri.Port -lt 56100 -or $uri.Port -gt 56999) {
  [void](Stop-GateProject); Fail 'env incomplete'
}
try {
  $health = Invoke-WebRequest -UseBasicParsing -TimeoutSec 20 -Uri ($api.TrimEnd('/') + '/auth/v1/health')
  if ([int]$health.StatusCode -ne 200) { throw 'bad' }
} catch { [void](Stop-GateProject); Fail 'start failed' }
$dbContainer = 'supabase_db_' + $projectId; $dbUrl = $map['DB_URL']; $mailUrl = $map['MAILPIT_URL']; if (-not $mailUrl) { $mailUrl = $map['INBUCKET_URL'] }; if (-not $mailUrl) { $mailUrl = 'http://127.0.0.1:' + $ports[8] }
$mailUri = $null; try { $mailUri = [Uri]$mailUrl } catch { $mailUri = $null }; $dbListen = 0; if ($dbUrl -match '^[a-z][a-z0-9+.-]*://[^@\r\n]*@(127\.0\.0\.1|localhost|\[::1\]):(\d+)/') { $dbListen = [int]$Matches[2] }
$mailHostOk = $mailUri -and ($mailUri.Host -eq '127.0.0.1' -or $mailUri.Host -eq 'localhost' -or $mailUri.Host -eq '::1')
if (-not $mailHostOk -or $mailUri.Port -ne [int]$ports[8] -or $dbListen -ne [int]$ports[1] -or $mailUrl -match '[\r\n]' -or $dbUrl -match '[\r\n]') { [void](Stop-GateProject); Fail 'env incomplete' }
$inboxOk = $false; foreach ($attempt in 1..10) { try { $inbox = Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 -Uri ($mailUrl.TrimEnd('/') + '/api/v1/info'); if ([int]$inbox.StatusCode -eq 200) { $inboxOk = $true; break } } catch { Start-Sleep -Seconds 1 } }
if (-not $inboxOk) { [void](Stop-GateProject); Fail 'mailpit' }
$expected = @(Get-ChildItem -LiteralPath (Join-Path $Work 'supabase\migrations') -Filter '*.sql' -File).Count
if ($expected -lt 1 -or (Get-MigrationCount) -ne $expected) { [void](Stop-GateProject); Fail 'migrations' }
$body = "API_URL=$api`nANON_KEY=$anon`nSERVICE_ROLE_KEY=$service`nMAILPIT_URL=$mailUrl`nGATE_DB_CONTAINER=$dbContainer`nDB_URL=$dbUrl`nDB_PORT=$dbListen`n"
[IO.File]::WriteAllText((Join-Path $Work '.env.gate'), $body, $utf8)
Write-Output 'API_URL'
Write-Output 'ANON_KEY'
Write-Output 'SERVICE_ROLE_KEY'
Write-Output $uri.Port
Write-Output "MAILPIT_URL`n$($mailUri.Port)`nGATE_DB_CONTAINER`n$dbContainer`nDB_PORT`n$dbListen"
exit 0
