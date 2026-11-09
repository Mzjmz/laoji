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
if (-not (Test-SupabaseUp)) {
  Push-Location $Scfg
  try {
    & npx supabase start
    if ($LASTEXITCODE -ne 0) { Write-Output 'supabase: fail'; exit 1 }
  } finally { Pop-Location }
  if (-not (Test-SupabaseUp)) { Write-Output 'supabase: fail'; exit 1 }
}

$status = @()
Push-Location $Scfg
try { $status = @( & npx supabase status -o env 2>$null ) } finally { Pop-Location }
foreach ($line in $status) {
  if ($line -match '^(SUPABASE_URL|SUPABASE_ANON_KEY|SUPABASE_SERVICE_ROLE_KEY)=(.*)$') {
    Set-Item -Path "Env:$($Matches[1])" -Value $Matches[2].Trim().Trim('"')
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
