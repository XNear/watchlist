# WatchList one-click build - compatibility wrapper (UTF-8 with BOM)
# Single source of truth: tools/build.py. This file only forwards to it.
# Preferred agent entry: python tools/build.py  (no execution-policy issues)
# User entry: ..\一键编译.bat  -> build.py directly

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$py = Join-Path $PSScriptRoot 'build.py'
if (-not (Test-Path -LiteralPath $py)) {
    Write-Host "[FAILED] build.py not found: $py"
    exit 1
}
& python $py
$code = $LASTEXITCODE
if ($null -eq $code) { $code = 1 }
if ($code -ne 0) {
    Write-Host ''
    Write-Host '[FAILED] Desktop exe was left unchanged.'
}
exit $code
