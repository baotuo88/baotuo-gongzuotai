# restart-dsh.ps1 - restart DeepSeek Harness (dsh) desktop app
#
# dsh is an Electron app whose browser process runs with a bare exe command
# line (no --type=, no --expose-internals). Ending it tears down all children.
# Relaunch MUST go through the desktop shortcut (explorer.exe <lnk>) because
# the exe depends on the shortcut's working directory; a bare Start-Process
# on the exe silently exits at startup.

$ErrorActionPreference = 'Stop'

# 快捷方式可能被整理到桌面子目录（例如「C-快捷方式」），按顺序查找。
$lnkCandidates = @(
    (Join-Path $env:USERPROFILE 'Desktop\DeepSeek Harness.lnk'),
    (Join-Path $env:USERPROFILE 'Desktop\C-快捷方式\DeepSeek Harness.lnk'),
    (Join-Path $env:USERPROFILE 'Desktop\快捷方式\DeepSeek Harness.lnk'),
    (Join-Path $env:PUBLIC 'Desktop\DeepSeek Harness.lnk')
)
$lnkPath = $lnkCandidates | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1

if (-not $lnkPath) {
    Write-Host "[restart-dsh] desktop shortcut not found in known locations, falling back to exe direct launch."
    $lnkPath = $null
}

# 不通过 WScript.Shell COM 读取快捷方式目标（部分环境会拦截 COM 实例化），
# 直接使用已知安装路径作为兜底。
$fallbackExe = 'D:\software\dsh\DeepSeek Harness.exe'
$processName = 'DeepSeek Harness.exe'
if (-not (Test-Path -LiteralPath $fallbackExe)) {
    Write-Error "[restart-dsh] dsh executable not found: $fallbackExe"
    exit 1
}

Write-Host "[restart-dsh] locating Electron browser (main) process ..."

$mains = Get-CimInstance Win32_Process -Filter "name='$processName'" |
    Where-Object { $_.CommandLine -notmatch '--type=' -and $_.CommandLine -notmatch 'expose-internals' }

if (-not $mains) {
    Write-Host "[restart-dsh] no browser process found."
} else {
    foreach ($p in $mains) {
        Write-Host "[restart-dsh] stopping browser PID=$($p.ProcessId) ..."
        Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    }
    $waited = 0
    while ($waited -lt 20) {
        $remaining = Get-CimInstance Win32_Process -Filter "name='$processName'" -ErrorAction SilentlyContinue
        if (-not $remaining) { break }
        Start-Sleep -Milliseconds 500
        $waited++
    }
}

if ($lnkPath) {
    Write-Host "[restart-dsh] relaunching dsh via desktop shortcut: $lnkPath"
    Start-Process -FilePath "explorer.exe" -ArgumentList "`"$lnkPath`""
} else {
    Write-Host "[restart-dsh] relaunching dsh directly: $fallbackExe"
    Start-Process -FilePath $fallbackExe -WorkingDirectory (Split-Path -Parent $fallbackExe)
}

Write-Host "[restart-dsh] waiting for dsh to come up ..."
for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Seconds 1
    $alive = @(Get-CimInstance Win32_Process -Filter "name='$processName'" -ErrorAction SilentlyContinue)
    if ($alive.Count -gt 0) {
        Write-Host "[restart-dsh] done. dsh is up with $($alive.Count) process(es)."
        exit 0
    }
}
Write-Host "[restart-dsh] WARNING: dsh did not start within 40s. Please launch it manually."
