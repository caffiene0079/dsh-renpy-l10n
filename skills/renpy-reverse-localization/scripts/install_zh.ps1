# Install the rebuilt zh patch into the real game folder.
# Only touches zz_zh_dlg_*.rpy / .rpyc and zz_zh_strings.rpy / .rpyc; keeps zz_zh_init.rpy.
# 用法：pwsh -File scripts\install_zh.ps1 -GameDir <游戏目录>
param(
  [Parameter(Mandatory = $true)]
  [string]$GameDir
)
$ErrorActionPreference = 'Stop'
$src = (Join-Path $PSScriptRoot 'out')
if (-not (Test-Path -LiteralPath $GameDir)) { throw "game dir missing: $GameDir" }
$game = Join-Path $GameDir 'game'
$backup = Join-Path $GameDir ('_old_zh_backup_' + (Get-Date -Format 'yyyyMMdd_HHmmss'))
New-Item -ItemType Directory -Path $backup -Force | Out-Null

$old = Get-ChildItem -LiteralPath $game -File | Where-Object { $_.Name -like 'zz_zh_dlg_*' -or $_.Name -eq 'zz_zh_strings.rpy' -or $_.Name -eq 'zz_zh_strings.rpyc' }
foreach ($f in $old) { Copy-Item -LiteralPath $f.FullName -Destination $backup -Force }
Write-Host "backed up $($old.Count) files -> $backup"

$old | Remove-Item -Force
$new = Get-ChildItem -LiteralPath $src -Filter '*.rpy'
foreach ($f in $new) { Copy-Item -LiteralPath $f.FullName -Destination $game -Force }
Write-Host "installed $($new.Count) patch files"

# clear stale compiled copies so the engine recompiles our sources
Get-ChildItem -LiteralPath $game -Filter 'zz_zh_dlg_*.rpyc' | Remove-Item -Force
if (Test-Path -LiteralPath (Join-Path $game 'zz_zh_strings.rpyc')) { Remove-Item -LiteralPath (Join-Path $game 'zz_zh_strings.rpyc') -Force }
Write-Host "cleared stale .rpyc"
