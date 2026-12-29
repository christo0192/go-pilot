# The simulation on real Windows with real WSL2: the closest thing to the owner's 16 GB PC.
# Go-pilot is installed by setup-windows.ps1 and opened by GoPilot.ps1, as from setup.cmd and the Start menu icon.
# -Part load   = first run, P1, P1b, P2b      -Part crash = first run, window closed, P3 with `wsl --terminate`, P4
# Only stand-in on this side: a local git remote in place of GitHub's.
param([Parameter(Mandatory)][ValidateSet('load', 'crash')][string]$Part)
$ErrorActionPreference = 'Stop'
$env:WSL_UTF8 = '1'
$Distro = 'Ubuntu'
$Repo = (Resolve-Path "$PSScriptRoot\..\..").Path
$Temp = $env:RUNNER_TEMP
$Evidence = Join-Path $Temp 'evidence'
$Clock = [Diagnostics.Stopwatch]::StartNew()
New-Item -ItemType Directory -Force $Evidence | Out-Null

function Say([string]$Text) { Write-Host ("[{0:mm\:ss}] {1}" -f $Clock.Elapsed, $Text) }
function Show-Windows([string]$When) {
  $os = Get-CimInstance Win32_OperatingSystem
  Say ("Windows {0}: {1:N1} of {2:N1} GB RAM free, {3:N1} of {4:N1} GB promised, C: {5:N1} GB free" -f $When, ($os.FreePhysicalMemory / 1MB), ($os.TotalVisibleMemorySize / 1MB), (($os.TotalVirtualMemorySize - $os.FreeVirtualMemory) / 1MB), ($os.TotalVirtualMemorySize / 1MB), ((Get-PSDrive C).Free / 1GB))
}
function ConvertTo-Mount([string]$Path) { '/mnt/' + $Path.Substring(0, 1).ToLower() + ($Path.Substring(2) -replace '\\', '/') }
function Invoke-Step([Parameter(ValueFromRemainingArguments)][string[]]$Arguments) {
  Say "step $Arguments"
  & wsl.exe -d $Distro --exec env "E2E_SEED=$env:GITHUB_RUN_ID" bash -lc 'exec node "$HOME/Go-pilot/scripts/e2e/sessions.mjs" "$@"' _ @Arguments | Out-Host
  $script:StepCode = $LASTEXITCODE
}
function Clear-KernelLog { & wsl.exe -d $Distro -u root --exec dmesg -C }
function Save-KernelLog([string]$Id) {
  $user = (& wsl.exe -d $Distro --exec whoami).Trim()
  & wsl.exe -d $Distro -u root --exec bash -c 'dmesg | grep -E "oom-kill:|Killed process|Out of memory" > "/home/$1/e2e-out/kernel-$2.txt"; chown "$1" "/home/$1/e2e-out/kernel-$2.txt"; dmesg | tail -40 > "/home/$1/e2e-out/dmesg-$2.txt"; true' _ $user $Id
  Invoke-Step kills $Id
}
function Open-GoPilot {
  $launcher = Join-Path $env:LOCALAPPDATA 'Programs\Go-pilot\GoPilot.ps1'
  Start-Process powershell.exe -WindowStyle Hidden -ArgumentList @('-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$launcher`"", '-Action', 'Launch')
}
function Get-Window { @(Get-CimInstance Win32_Process -Filter "Name='wsl.exe'" | Where-Object { $_.CommandLine -match 'gopilot-session\.sh' }) }
function Wait-For([string]$What, [scriptblock]$Condition, [int]$Seconds) {
  $end = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $end) { if (& $Condition) { Say "$What"; return $true }; Start-Sleep -Milliseconds 500 }
  Say "NOT within $Seconds s: $What"; return $false
}
function Add-Mark([string]$Id, [string]$What, $Value, [string]$Rule, $Limit, [string]$Unit = '') {
  # Kept in the same list as the marks from Linux; judged there.
  $line = @{ id = $Id; what = $What; value = $Value; rule = $Rule; limit = $Limit; unit = $Unit; detail = '' } | ConvertTo-Json -Compress
  $line | & wsl.exe -d $Distro --exec bash -c 'mkdir -p ~/e2e-out; tr -d "\r" >> ~/e2e-out/marks.jsonl'
}

$code = 1
try {
  Show-Windows 'at the start'
  $remote = Join-Path $Temp 'remote.git'
  & git clone --quiet --bare $Repo $remote
  & git -C $remote update-ref refs/heads/main (& git -C $Repo rev-parse HEAD)
  & git -C $remote symbolic-ref HEAD refs/heads/main

  Say 'setup-windows.ps1 on a PC without WSL distribution'
  & powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "$Repo\setup-windows.ps1" -SkipGatewayKey -RepoUrl (ConvertTo-Mount $remote) *>&1 | Tee-Object "$Evidence\setup.txt" | Out-Host
  $setup = $LASTEXITCODE
  Say "setup finished with exit code $setup"
  Add-Mark 'SETUP' 'setup-windows.ps1 exit code' $setup '=' 0
  Add-Mark 'SETUP' 'time for the whole setup' ([math]::Round($Clock.Elapsed.TotalMinutes, 1)) '<=' 20 'min'
  $opened = Wait-For 'the window that setup opens is there' { (Get-Window).Count -gt 0 } 120
  Add-Mark 'SETUP' 'setup opened Go-pilot in a window' $opened '=' $true
  Show-Windows 'after setup'

  Invoke-Step up /mnt/c/Projects
  Show-Windows 'with 8 sessions'
  if ($Part -eq 'load') {
    Invoke-Step p1
    Clear-KernelLog; Invoke-Step p1b; Save-KernelLog P1b
    Show-Windows 'after six builds at once'
    Clear-KernelLog; Invoke-Step p2b; Save-KernelLog P2b
    $expected = 'SETUP', 'FIRST', 'P1', 'P1b', 'P2b'
  } else {
    Say 'closing the window'
    Get-Window | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    $closed = Wait-For 'the window is gone' { (Get-Window).Count -eq 0 } 20
    Add-Mark 'P3' 'window closed' $closed '=' $true
    Invoke-Step alive
    Invoke-Step wave
    Invoke-Step p4a
    Invoke-Step p3a
    Say 'the PC crashes: wsl --terminate'
    & wsl.exe --terminate $Distro | Out-Null
    $stopped = Wait-For 'Ubuntu has stopped' { ((& wsl.exe -l --running -q) -join ' ') -notmatch $Distro } 30
    Invoke-Step api
    Add-Mark 'P3' 'Linux was really stopped' $stopped '=' $true
    Open-GoPilot
    Invoke-Step p3b 'click on the icon'
    Invoke-Step lock
    $logs = ConvertTo-Mount (Join-Path $env:LOCALAPPDATA 'Go-pilot')
    Invoke-Step p4b $logs
    $expected = 'SETUP', 'FIRST', 'P3', 'P4'
  }
  Invoke-Step verdict @expected
  $code = $StepCode
} catch {
  Say "STOPPED: $($_.Exception.Message) $($_.ScriptStackTrace)"
} finally {
  Show-Windows 'at the end'
  $target = ConvertTo-Mount $Evidence
  & wsl.exe -d $Distro --exec bash -c 'mkdir -p "$1/linux"; cp -r ~/e2e-out "$1/linux/"; cp -r ~/.local/state/gopilot "$1/linux/state"; true' _ $target
  Copy-Item -Recurse -ErrorAction SilentlyContinue (Join-Path $env:LOCALAPPDATA 'Go-pilot\logs') "$Evidence\launcher-logs"
}
exit $code
