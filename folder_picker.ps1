$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()
$request = [Console]::In.ReadToEnd() | ConvertFrom-Json
$picker = New-Object System.Windows.Forms.FolderBrowserDialog
$picker.Description = '영상이 들어 있는 폴더를 선택하세요.'
$picker.ShowNewFolderButton = $false
if ($picker.PSObject.Properties.Name -contains 'UseDescriptionForTitle') {
    $picker.UseDescriptionForTitle = $true
}
if ($request.path -and (Test-Path -LiteralPath $request.path -PathType Container)) {
    $picker.SelectedPath = $request.path
}
try {
    if ($picker.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
        [Console]::Write((@{path=$picker.SelectedPath;cancelled=$false} | ConvertTo-Json -Compress))
    } else {
        [Console]::Write((@{cancelled=$true} | ConvertTo-Json -Compress))
    }
} finally {
    $picker.Dispose()
}
