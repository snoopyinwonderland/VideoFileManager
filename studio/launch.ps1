$ErrorActionPreference='Stop'
$studioRoot=$PSScriptRoot
$electronPath=Join-Path (Split-Path $studioRoot -Parent) 'node_modules\electron\dist\electron.exe'
if(-not (Test-Path -LiteralPath $electronPath)){$electronPath=Join-Path $studioRoot 'node_modules\electron\dist\electron.exe'}
$logFolder=Join-Path $studioRoot 'data\logs'
New-Item -ItemType Directory -Path $logFolder -Force | Out-Null
$launchStamp=(Get-Date -Format 'yyyyMMdd_HHmmss')+'_'+[Guid]::NewGuid().ToString('N').Substring(0,8)
$stdoutPath=Join-Path $logFolder ('desktop_'+$launchStamp+'.stdout.log')
$stderrPath=Join-Path $logFolder ('desktop_'+$launchStamp+'.stderr.log')
$launchRecord=Join-Path $studioRoot 'data\desktop-launch.json'
$record=@{started=[DateTime]::UtcNow.ToString('o');status='starting';stdout=$stdoutPath;stderr=$stderrPath}
function Save-LaunchRecord {
  $record | ConvertTo-Json | Set-Content -LiteralPath $launchRecord -Encoding UTF8
}
function Get-ReadyWindow {
  $readyPath=Join-Path $studioRoot 'data\desktop-ready.json'
  try {
    $ready=Get-Content -LiteralPath $readyPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $readyProcess=Get-Process -Id ([int]$ready.pid) -ErrorAction Stop
    # Compare the actual window and executable. Process StartTime can use a
    # different timezone from JavaScript timestamps on some Windows hosts.
    if ($ready.visible -and $readyProcess.ProcessName -eq 'electron' -and $readyProcess.MainWindowHandle -ne 0 -and $readyProcess.Path -eq $electronPath -and $readyProcess.MainWindowTitle -eq $ready.title) {
      return $ready
    }
  } catch { }
  return $null
}
try {
  if (-not (Test-Path -LiteralPath $electronPath)) { throw 'Electron runtime was not found: '+$electronPath }
  # The desktop launcher must not inherit a development shell's Node/test mode.
  Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
  Remove-Item Env:\STUDIO_TEST_MODE -ErrorAction SilentlyContinue
  Save-LaunchRecord
  $desktopProcess=Start-Process -FilePath $electronPath -ArgumentList @(('"'+$studioRoot+'"')) -WorkingDirectory $studioRoot -WindowStyle Hidden -RedirectStandardOutput $stdoutPath -RedirectStandardError $stderrPath -PassThru
  $record.pid=$desktopProcess.Id
  Save-LaunchRecord
  $deadline=[DateTime]::UtcNow.AddSeconds(45)
  do {
    $ready=Get-ReadyWindow
    if ($ready) {
      $record.status='ready';$record.window_pid=$ready.pid;Save-LaunchRecord
      Write-Output 'News Archive Studio is ready.'
      exit 0
    }
    $desktopProcess.Refresh()
    if ($desktopProcess.HasExited) {
      # A second launch exits after asking the existing window to come forward.
      Start-Sleep -Milliseconds 500
      $ready=Get-ReadyWindow
      if ($ready) {
        $record.status='ready';$record.window_pid=$ready.pid;Save-LaunchRecord
        Write-Output 'News Archive Studio is already open.'
        exit 0
      }
      throw ('The desktop process exited before opening a window (exit code '+$desktopProcess.ExitCode+').')
    }
    Start-Sleep -Milliseconds 250
  } while ([DateTime]::UtcNow -lt $deadline)
  throw 'The desktop window did not become ready within 45 seconds. It may still be starting.'
} catch {
  $record.status='error';$record.error=$_.Exception.Message;Save-LaunchRecord
  Write-Host $_.Exception.Message -ForegroundColor Red
  if (Test-Path -LiteralPath $stderrPath) { Get-Content -LiteralPath $stderrPath -Tail 14 | Write-Host }
  Write-Host ('Log: '+$stderrPath)
  exit 1
}
