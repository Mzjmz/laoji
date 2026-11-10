# Local trial. No secrets on stdout. Does not reset data or remove disks.
$ErrorActionPreference = 'Stop'
$Root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$Scfg = 'D:\codeSpace\BigModel\laoji\wt\S-CFG'
$Trial = Join-Path $PSScriptRoot 'trial.mjs'
$Web = Join-Path $Root 'web'
if (-not $Root.StartsWith('D:\', [StringComparison]::OrdinalIgnoreCase)) { Write-Output 'path: fail'; exit 1 }

function Test-SupabaseUp {
  try {
    $res = Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 -Uri 'http://127.0.0.1:55321/auth/v1/health'
    return [int]$res.StatusCode -eq 200
  } catch { return $false }
}

& docker info --format '{{.ServerVersion}}' *> $null
if ($LASTEXITCODE -ne 0) { Write-Output 'docker: fail'; exit 1 }
function New-CliRoot {
  $src = [IO.File]::ReadAllText((Join-Path $Scfg 'supabase\config.toml'))
  $toml = [regex]::Replace($src, '\r?\n\[inbucket\][\s\S]*?(?=\r?\n\[|\s*$)', "`n")
  $root = Join-Path $env:TEMP 'fx-trial-launcher-sb'
  $destDir = Join-Path $root 'supabase'
  New-Item -ItemType Directory -Force -Path $destDir | Out-Null
  $utf8 = New-Object System.Text.UTF8Encoding $false
  [IO.File]::WriteAllText((Join-Path $destDir 'config.toml'), $toml, $utf8)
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
  try { return @(cmd.exe /d /s /c "$Line 2>nul") }
  finally { Pop-Location }
}

# Pin the supabase CLI to the cached 3.0.0. Bare npx would offer to install the newest release and wait on a prompt the hidden window never shows.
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
$sb = Find-SupabaseCli
if (-not $sb) { Write-Output "supabase-cli: missing $SupabaseCliVersion"; exit 1 }
$cli = New-CliRoot
if (-not (Test-SupabaseUp)) {
  Invoke-At $cli "$sb start" | Out-Null
  if ($LASTEXITCODE -ne 0 -or -not (Test-SupabaseUp)) { Write-Output 'supabase: fail'; exit 1 }
}

$map = @{
  API_URL = 'SUPABASE_URL'
  SUPABASE_URL = 'SUPABASE_URL'
  ANON_KEY = 'SUPABASE_ANON_KEY'
  SUPABASE_ANON_KEY = 'SUPABASE_ANON_KEY'
  SERVICE_ROLE_KEY = 'SUPABASE_SERVICE_ROLE_KEY'
  SUPABASE_SERVICE_ROLE_KEY = 'SUPABASE_SERVICE_ROLE_KEY'
}
$status = @(Invoke-At $cli "$sb status -o env")
if ($LASTEXITCODE -ne 0) { Write-Output 'supabase: fail'; exit 1 }
foreach ($line in $status) {
  if ($line -match '^(?:export\s+)?(API_URL|SUPABASE_URL|ANON_KEY|SUPABASE_ANON_KEY|SERVICE_ROLE_KEY|SUPABASE_SERVICE_ROLE_KEY)=(.*)$') {
    Set-Item -Path "Env:$($map[$Matches[1]])" -Value $Matches[2].Trim().Trim('"').Trim("'").Trim()
  }
}
$env:APP_ENV = 'dev'
$login = 'http://127.0.0.1:3001/login'
$job = Start-Job -ScriptBlock {
  param($url)
  $deadline = (Get-Date).AddMinutes(3)
  while ((Get-Date) -lt $deadline) {
    try {
      $page = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 -Uri $url
      if ($page.StatusCode -ge 200 -and $page.StatusCode -lt 500) { Start-Process $url; break }
    } catch { }
    Start-Sleep -Seconds 1
  }
} -ArgumentList $login
Set-Location $Web
& node $Trial --port 3001 --bridge
$code = $LASTEXITCODE
Stop-Job $job -ErrorAction SilentlyContinue
Remove-Job $job -Force -ErrorAction SilentlyContinue
exit $code
