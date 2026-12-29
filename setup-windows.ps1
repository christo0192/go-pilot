[CmdletBinding()]
param(
  [switch]$Resume,
  [string]$BootstrapPath,
  # Ask nothing about the optional model gateway key (unattended setup).
  [switch]$SkipGatewayKey,
  # Another copy of Go-pilot: a web address, or a folder as Linux sees it.
  [ValidatePattern('^[A-Za-z0-9:/._@~+-]+$')]
  [string]$RepoUrl = 'https://github.com/christo0192/go-pilot.git',
  # Free space needed on the Windows drive; 0 = decide by what is installed.
  [ValidateRange(0, 100000)]
  [int]$MinFreeGB = 0
)

$ErrorActionPreference = 'Stop'
# Not a default value above: Windows PowerShell has no $PSScriptRoot there yet.
if (-not $BootstrapPath) { $BootstrapPath = Join-Path $PSScriptRoot 'setup.cmd' }
$oldWslenv = $env:WSLENV
$Distro = 'Ubuntu'
$RepoDir = '~/Go-pilot'
$ResumeName = 'GoPilotSetupResume'

function Step([string]$Text) { Write-Host "`n==> $Text" -ForegroundColor Cyan }
function Fail([string]$Text) { throw $Text }
function Invoke-Wsl([string[]]$Arguments) {
  & wsl.exe -d $Distro @Arguments
  if ($LASTEXITCODE -ne 0) { Fail "WSL command failed (exit $LASTEXITCODE): $($Arguments -join ' ')" }
}
function Test-Administrator {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = [Security.Principal.WindowsPrincipal]::new($id)
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}
function Set-Resume {
  $cmd = 'cmd.exe /c ""{0}" -Resume"' -f $BootstrapPath
  # A new Windows account does not have this key yet.
  $runOnce = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce'
  if (-not (Test-Path $runOnce)) { New-Item -Path $runOnce -Force | Out-Null }
  New-ItemProperty -Path $runOnce `
    -Name $ResumeName -Value $cmd -PropertyType String -Force | Out-Null
}
function Clear-Resume {
  Remove-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce' `
    -Name $ResumeName -ErrorAction SilentlyContinue
}
function Read-Secret([string]$Prompt) {
  $secure = Read-Host $Prompt -AsSecureString
  if ($secure.Length -eq 0) { return '' }
  $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}
function Test-WorkhorseKey([string]$Value) {
  return -not [string]::IsNullOrWhiteSpace($Value) -and $Value -match '^sk-[\x21-\x7E]+$'
}

# Returns one plain sentence when there is too little room, otherwise nothing.
function Get-DiskProblem([double]$FreeGB, [double]$NeedGB, [string]$Drive) {
  if ($FreeGB -ge $NeedGB) { return }
  'Drive {0} has {1:N1} GB free and Go-pilot needs {2:N0} GB. Free some space (Windows Settings > System > Storage), then open setup.cmd again.' -f $Drive, $FreeGB, $NeedGB
}
# Linux may take half of the PC's memory. Windows must be able to promise that
# and still have something left, or both sides run short together.
function Get-MemoryWarning([double]$LeftGB, [double]$TotalGB) {
  $needGB = $TotalGB / 2 + 2
  if ($LeftGB -ge $needGB) { return }
  'Windows has only {0:N1} GB of memory left to give and Go-pilot may use {1:N0} GB. Restart Windows and do not open Claude Code in Windows, then open setup.cmd again.' -f $LeftGB, ($TotalGB / 2)
}
function Test-ThisPC([bool]$CanAsk) {
  $drive = [IO.Path]::GetPathRoot($env:LOCALAPPDATA)
  $need = $MinFreeGB
  if ($need -eq 0) {
    $installed = Test-Path (Join-Path $env:LOCALAPPDATA 'Programs\Go-pilot\config.json')
    $need = if ($installed) { 2 } else { 12 }
  }
  $problem = Get-DiskProblem ([IO.DriveInfo]::new($drive).AvailableFreeSpace / 1GB) $need $drive.TrimEnd('\')
  if ($problem) { Stop-Setup $problem }

  $os = Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue
  if (-not $os) { return }
  $warning = Get-MemoryWarning ($os.FreeVirtualMemory / 1MB) ($os.TotalVisibleMemorySize / 1MB)
  if (-not $warning) { return }
  Write-Host "`n$warning" -ForegroundColor Yellow
  if ($CanAsk) { [void](Read-Host 'To install now anyway, press Enter. To stop, close this window') }
}
# An expected stop: the sentence is the whole message, nothing has gone wrong.
function Stop-Setup([string]$Text) {
  Write-Host "`n$Text" -ForegroundColor Yellow
  exit 1
}

try {
  Write-Host "`n============================================================"
  Write-Host ' Go-pilot one-click setup (Windows + Ubuntu WSL)'
  Write-Host "============================================================`n"

  $isAdministrator = Test-Administrator
  Test-ThisPC -CanAsk (-not $isAdministrator -and -not $SkipGatewayKey)

  if (-not $isAdministrator) {
    Step 'Requesting Administrator permission for WSL setup'
    # Elevate the already staged batch bootstrap itself. ShellExecute handles
    # its path atomically, avoiding Start-Process argument quoting failures.
    # The elevated batch stays open on failure, so the real error remains visible.
    # The options contain no spaces or quotes (see param), so they pass as they are.
    $options = @{}
    $forward = @()
    if ($Resume) { $forward += '-Resume' }
    if ($SkipGatewayKey) { $forward += '-SkipGatewayKey' }
    if ($PSBoundParameters.ContainsKey('RepoUrl')) { $forward += '-RepoUrl', $RepoUrl }
    if ($MinFreeGB -gt 0) { $forward += '-MinFreeGB', "$MinFreeGB" }
    if ($forward.Count -gt 0) { $options.ArgumentList = $forward }
    try {
      $process = Start-Process -FilePath $BootstrapPath -Verb RunAs @options `
        -WorkingDirectory (Split-Path -Parent $BootstrapPath) -Wait -PassThru
    } catch {
      Stop-Setup 'Setup needs your permission. Open setup.cmd again and choose Yes when Windows asks.'
    }
    exit $process.ExitCode
  }

  if (-not (Get-Command wsl.exe -ErrorAction SilentlyContinue)) {
    Step 'Enabling Windows features required by WSL'
    Set-Resume
    & dism.exe /online /enable-feature /featurename:Microsoft-Windows-Subsystem-Linux /all /norestart
    if ($LASTEXITCODE -ne 0) { Fail 'Windows could not enable WSL.' }
    & dism.exe /online /enable-feature /featurename:VirtualMachinePlatform /all /norestart
    if ($LASTEXITCODE -ne 0) { Fail 'Windows could not enable Virtual Machine Platform.' }
    Write-Host 'Windows may restart now. Setup will resume automatically after sign-in.' -ForegroundColor Yellow
    Restart-Computer -Confirm
    exit 0
  }

  Step 'Selecting the dedicated Ubuntu distribution'
  # Older Windows PowerShell can surface `wsl --list --quiet` as NUL-padded
  # text. Use the regex operator: String.Replace(char, char) cannot accept an
  # empty replacement and aborts before distro selection.
  $distros = @(& wsl.exe --list --quiet | ForEach-Object { ($_ -replace "`0", '').Trim() })
  if ($Distro -notin $distros) {
    Set-Resume
    & wsl.exe --install -d $Distro --no-launch
    # 3010 is the Windows code for "done, but restart first".
    if ($LASTEXITCODE -notin 0, 3010) { Fail 'Windows could not download Ubuntu. Check the internet connection and that virtualization is switched on in the BIOS.' }
  }

  # Launching as root completes distro registration without the interactive
  # Ubuntu username wizard. We create a predictable non-root user ourselves.
  Step 'Initializing Ubuntu'
  & wsl.exe -d $Distro -u root -- true
  if ($LASTEXITCODE -ne 0) {
    if ($Resume) {
      Stop-Setup 'Ubuntu does not start, also after a restart of Windows. Usually virtualization is switched off: ask the person who looks after your PC to switch it on in the BIOS, then open setup.cmd again.'
    }
    Write-Host 'Ubuntu needs a Windows restart. Setup will resume after sign-in.' -ForegroundColor Yellow
    Set-Resume
    Restart-Computer -Confirm
    exit 0
  }

  $actualUser = (& wsl.exe -d $Distro -- whoami).Trim()
  if ($LASTEXITCODE -ne 0) { Fail 'Could not determine the Ubuntu default user.' }
  if ($actualUser -eq 'root') {
    $linuxUser = ($env:USERNAME.ToLowerInvariant() -replace '[^a-z0-9_-]', '')
    if ($linuxUser -notmatch '^[a-z_]') { $linuxUser = "user$linuxUser" }
    if ([string]::IsNullOrWhiteSpace($linuxUser)) { $linuxUser = 'gopilot' }
    $bootstrap = @"
set -e
id '$linuxUser' >/dev/null 2>&1 || useradd -m -s /bin/bash '$linuxUser'
# An earlier default (or a broken one) would win over ours; the rest stays.
if [ -f /etc/wsl.conf ]; then sed -i '/^default *=/d' /etc/wsl.conf; fi
printf '\n[user]\ndefault=$linuxUser\n' >> /etc/wsl.conf
"@
    # This file may have Windows line ends, which bash would take as part of the words.
    Invoke-Wsl @('-u', 'root', '--exec', 'bash', '-c', ($bootstrap -replace "`r", ''))
    & wsl.exe --terminate $Distro
    Start-Sleep -Seconds 5
    $actualUser = (& wsl.exe -d $Distro -- whoami).Trim()
    if ($actualUser -ne $linuxUser) { Fail "Ubuntu default user is '$actualUser', expected '$linuxUser'." }
  } else {
    $linuxUser = $actualUser
    Write-Host "Using existing Ubuntu user '$linuxUser'; its files and settings are preserved."
  }

  $hasExistingKey = $false
  & wsl.exe -d $Distro --exec bash -lc "LC_ALL=C grep -qE '^WORKHORSE_GATEWAY_KEY=sk-[[:graph:]]+$' $RepoDir/deploy/.env 2>/dev/null"
  if ($LASTEXITCODE -eq 0) { $hasExistingKey = $true }
  $keyPrompt = if ($hasExistingKey) {
    'Paste a replacement WORKHORSE_GATEWAY_KEY, or press Enter to keep the installed key (hidden; use right-click or Shift+Insert, not Ctrl+V)'
  } else {
    'Optional WORKHORSE_GATEWAY_KEY for extra worker models: press Enter to skip, or paste it (hidden; use right-click or Shift+Insert, not Ctrl+V)'
  }
  $key = if ($SkipGatewayKey) { '' } else { Read-Secret $keyPrompt }
  if (-not [string]::IsNullOrWhiteSpace($key) -and -not (Test-WorkhorseKey $key)) {
    Fail 'The workhorse key is invalid. It must start with sk- and contain printable characters only. At the hidden prompt, paste with right-click or Shift+Insert rather than Ctrl+V.'
  }
  if ([string]::IsNullOrWhiteSpace($key) -and -not $hasExistingKey) {
    Write-Host 'No model gateway key: Claude Code sessions work without it.'
  }
  if (-not [string]::IsNullOrWhiteSpace($key)) {
    $parts = @($oldWslenv -split ':' | Where-Object { $_ -and $_ -notmatch '^GOPILOT_WORKHORSE_KEY(?:/|$)' })
    $env:WSLENV = (@($parts) + 'GOPILOT_WORKHORSE_KEY/u') -join ':'
    $env:GOPILOT_WORKHORSE_KEY = $key
  }

  Step 'Installing base packages'
  Invoke-Wsl @('-u', 'root', '--', 'bash', '-c', 'export DEBIAN_FRONTEND=noninteractive; apt-get update -y >/dev/null && apt-get install -y ca-certificates curl git >/dev/null')

  Step 'Fetching Go-pilot safely into the Linux filesystem'
  $fetch = "if [ -d $RepoDir/.git ]; then git -C $RepoDir diff --quiet && git -C $RepoDir diff --cached --quiet || { echo 'Existing Go-pilot checkout has local changes; refusing to overwrite.' >&2; exit 20; }; git -C $RepoDir pull --ff-only; else git clone '$RepoUrl' $RepoDir; fi"
  Invoke-Wsl @('--exec', 'bash', '-lc', $fetch)

  Step 'Provisioning Node, Docker, and systemd'
  Invoke-Wsl @('-u', 'root', '--', 'bash', "/home/$linuxUser/Go-pilot/scripts/oneclick-root.sh", 'provision', $linuxUser)
  & wsl.exe --terminate $Distro
  Start-Sleep -Seconds 6
  Invoke-Wsl @('-u', 'root', '--', 'bash', "/home/$linuxUser/Go-pilot/scripts/oneclick-root.sh", 'post-restart')

  Step 'Installing Herdr, Pi, Claude Code, Codex CLI, and Go-pilot'
  Invoke-Wsl @('--', 'bash', '-lc', "cd $RepoDir && bash install.sh --one-click")
  Clear-Resume

  Step 'Installing the Go-pilot Windows app'
  $repoLinuxPath = "/home/$linuxUser/Go-pilot"
  $repoWindowsPath = (& wsl.exe -d $Distro -u $linuxUser -- wslpath -w $repoLinuxPath).Trim()
  if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($repoWindowsPath)) {
    Fail 'Could not resolve the Go-pilot WSL checkout as a Windows path.'
  }
  $appInstaller = Join-Path $repoWindowsPath 'desktop\windows\Install-GoPilotApp.ps1'
  & powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File $appInstaller `
    -Distro $Distro -LinuxUser $linuxUser -RepoLinuxPath $repoLinuxPath -RepoWindowsPath $repoWindowsPath
  if ($LASTEXITCODE -ne 0) { Fail 'The Go-pilot Windows app did not install.' }

  Step 'Opening the resumable Go-pilot session'
  $launcher = Join-Path $env:LOCALAPPDATA 'Programs\Go-pilot\GoPilot.ps1'
  Start-Process powershell.exe -ArgumentList @(
    '-NoLogo', '-NoProfile', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass',
    '-File', "`"$launcher`"", '-Action', 'Launch'
  )
  Write-Host "`nREADY. The Go-pilot window opens now. Next time, open Go-pilot from the Start menu." -ForegroundColor Green
  Write-Host 'On its Home screen, press a to add your Claude account.' -ForegroundColor Green
  exit 0
} catch {
  Write-Host "`nSETUP FAILED: $($_.Exception.Message)" -ForegroundColor Red
  Write-Host 'Open setup.cmd again: it continues where it stopped and keeps what is there. If it stops at the same point, see "When something goes wrong" in docs/INSTALL.md.' -ForegroundColor Yellow
  exit 1
} finally {
  $env:GOPILOT_WORKHORSE_KEY = $null
  $env:WSLENV = $oldWslenv
}
