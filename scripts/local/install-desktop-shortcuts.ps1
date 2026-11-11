[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [string]$Target = [Environment]::GetFolderPath('Desktop')
)

$ErrorActionPreference = 'Stop'
$trial = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'laoji-trial.ps1'))
$mail = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'open-mailpit.ps1'))
$ico = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'laoji.ico'))
foreach ($script in @($trial, $mail)) {
  if (-not $script.StartsWith('D:\', [StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath $script)) {
    Write-Output 'path: fail'
    exit 1
  }
}
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$fullTarget = [IO.Path]::GetFullPath($Target)
if ($env:LAOJI_SHORTCUT_TEST -eq '1') {
  $prefix = $root.TrimEnd('\') + '\'
  if (-not $PSBoundParameters.ContainsKey('Target') -or -not (($fullTarget.TrimEnd('\') + '\').StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase))) {
    Write-Output 'target: refused'
    exit 1
  }
}
if (-not (Test-Path -LiteralPath $fullTarget)) { Write-Output 'target: missing'; exit 1 }
if (-not (Test-Path -LiteralPath $ico)) { Write-Output 'icon: missing'; exit 1 }
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$shell = New-Object -ComObject WScript.Shell
$links = @(
  @{ Name = '老己.lnk'; Script = $trial },
  @{ Name = '老己-收验证码.lnk'; Script = $mail }
)
foreach ($item in $links) {
  $lnk = Join-Path $fullTarget $item.Name
  if (-not $PSCmdlet.ShouldProcess($lnk)) { continue }
  $sc = $shell.CreateShortcut($lnk)
  $sc.TargetPath = $powershell
  $sc.Arguments = "-WindowStyle Hidden -ExecutionPolicy Bypass -File `"$($item.Script)`""
  $sc.WorkingDirectory = Join-Path $root 'web'
  if ($item.Name -eq '老己.lnk') { $sc.IconLocation = "$ico,0" }
  $sc.Save()
}
