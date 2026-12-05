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

Write-Host "Starting EdgeFlow CDN backend (Origin + 3 Edge PoPs + Gateway)..." -ForegroundColor Cyan
$BackendProc = Start-Process -FilePath "$Root\.venv\Scripts\python.exe" -ArgumentList "-m", "backend.runner" -WorkingDirectory $Root -PassThru

# Wait for Gateway (:8000) and Origin (:8001) to be healthy before starting Vite UI
$GatewayReady = $false
$Deadline = (Get-Date).AddSeconds(25)
while ((Get-Date) -lt $Deadline) {
    if ($BackendProc.HasExited) {
        throw "EdgeFlow backend exited unexpectedly with code $($BackendProc.ExitCode)."
    }
    try {
        $gw = Invoke-WebRequest -Uri "http://127.0.0.1:8000/health" -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop
        $orig = Invoke-WebRequest -Uri "http://127.0.0.1:8001/health" -UseBasicParsing -TimeoutSec 2 -ErrorAction SilentlyContinue
        if ($gw.StatusCode -eq 200 -and $orig) {
            $GatewayReady = $true
            break
        }
    }
    catch {
        # Backend still booting — wait briefly
    }
    Start-Sleep -Milliseconds 300
}

if ($GatewayReady) {
    Write-Host "Backend ready! Launching React Control Plane on http://127.0.0.1:5173 ..." -ForegroundColor Green
}
else {
    Write-Host "Warning: Backend health check timed out; starting UI anyway..." -ForegroundColor Yellow
}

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
