$ErrorActionPreference = 'Stop'
$appRoot = $PSScriptRoot
$bundledPython = $env:TV_CUTTER_PYTHON
if(-not $bundledPython){
    $pythonCommand=Get-Command python -ErrorAction SilentlyContinue
    if($pythonCommand -and $pythonCommand.Source -notlike '*WindowsApps*'){$bundledPython=$pythonCommand.Source}
}
if(-not $bundledPython){$bundledPython=Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe'}
if (-not (Test-Path -LiteralPath $bundledPython)) { throw 'Install Python 3.12 and Node.js 22.12+ first, or set TV_CUTTER_PYTHON to python.exe.' }
$appPython = Join-Path $appRoot '.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $appPython)) {
    & $bundledPython -m venv --without-pip (Join-Path $appRoot '.venv')
    if ($LASTEXITCODE -ne 0) { throw 'Could not create virtual environment.' }
}
& $bundledPython -m pip --python $appPython install -r (Join-Path $appRoot 'requirements.txt')
if ($LASTEXITCODE -ne 0) { throw 'Package installation failed.' }
& $appPython -X utf8 (Join-Path $appRoot 'download_models.py')
if ($LASTEXITCODE -ne 0) { throw 'Model download failed.' }
& $appPython -X utf8 (Join-Path $appRoot 'studio\download_segmentation.py')
if ($LASTEXITCODE -ne 0) { throw 'Segmentation model download failed.' }
Push-Location $appRoot
try {
    & npm.cmd ci --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw 'Desktop dependency installation failed.' }
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw 'Desktop build failed.' }
} finally { Pop-Location }
& (Join-Path $appRoot 'studio\launch.ps1')
