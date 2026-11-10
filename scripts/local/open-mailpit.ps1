$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'laoji-trial.ps1')
if ($env:LAOJI_TRIAL_LIB -eq '1') { return }
Show-BrowserFront 'http://127.0.0.1:55324'
