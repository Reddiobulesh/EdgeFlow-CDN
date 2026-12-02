# Unified single-command launcher for EdgeFlow CDN (Backend + Frontend)
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root

# Stop any previous EdgeFlow-CDN processes to prevent duplicate port bindings
Get-CimInstance Win32_Process | Where-Object {
    ($_.Name -eq 'python.exe' -and $_.CommandLine -match 'EdgeFlow-CDN' -and $_.CommandLine -match 'backend\.') -or
    ($_.Name -eq 'node.exe' -and $_.CommandLine -match 'EdgeFlow-CDN')
} | ForEach-Object {
    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
}
Start-Sleep -Milliseconds 500

Write-Host "Starting EdgeFlow CDN (Origin + 3 Edge PoPs + Gateway + React UI)..." -ForegroundColor Cyan

$BackendProc = Start-Process -FilePath "$Root\.venv\Scripts\python.exe" -ArgumentList "-m", "backend.runner" -WorkingDirectory $Root -PassThru

try {
    Set-Location "$Root\frontend"
    npm run dev
}
finally {
    if ($BackendProc -and -not $BackendProc.HasExited) {
        Write-Host "`nStopping EdgeFlow backend cluster..." -ForegroundColor Yellow
        Stop-Process -Id $BackendProc.Id -Force -ErrorAction SilentlyContinue
    }
}
