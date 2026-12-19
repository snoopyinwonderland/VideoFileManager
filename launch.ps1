param([switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$appRoot = $PSScriptRoot
$appPython = Join-Path $appRoot '.venv\Scripts\python.exe'
$appUrl = 'http://127.0.0.1:8766'
if (-not (Test-Path -LiteralPath $appPython)) {
    throw 'Run setup.cmd first.'
}
$isRunning = $false
$dataFolder = Join-Path $appRoot 'data'
New-Item -ItemType Directory -Path $dataFolder -Force | Out-Null
$supervisorScript = Join-Path $appRoot 'supervisor.py'
Start-Process -FilePath $appPython -ArgumentList @('-X', 'utf8', ('"' + $supervisorScript + '"')) -WorkingDirectory $appRoot -WindowStyle Hidden | Out-Null
try {
    $response = Invoke-RestMethod -Uri ($appUrl + '/api/health') -TimeoutSec 2
    if ($response -is [string]) { $response = $response | ConvertFrom-Json }
    $isRunning = $response.application -eq 'tv-cutter'
} catch { }
if (-not $isRunning) {
    for ($attempt = 0; $attempt -lt 40; $attempt++) {
        Start-Sleep -Milliseconds 500
        try {
            $response = Invoke-RestMethod -Uri ($appUrl + '/api/health') -TimeoutSec 2
            if ($response -is [string]) { $response = $response | ConvertFrom-Json }
            if ($response.application -eq 'tv-cutter') { $isRunning = $true; break }
        } catch { }
    }
}
if (-not $isRunning) { throw 'TV Cutter did not start. See data\logs\supervisor.log.' }
if (-not $NoBrowser) { Start-Process $appUrl }
Write-Output ('TV Cutter ready: ' + $appUrl)
