[CmdletBinding()]
param(
    [ValidateSet('Launch', 'Update', 'Rollback', 'Doctor', 'Voice', 'Uninstall')]
    [string]$Action = 'Launch',
    [ValidateSet('stable', 'nightly')]
    [string]$Channel,
    [switch]$Silent
)

$ErrorActionPreference = 'Stop'
$InstallDir = $PSScriptRoot
$ConfigPath = Join-Path $InstallDir 'config.json'
$LogDir = Join-Path $env:LOCALAPPDATA 'Go-pilot\logs'
$LogPath = Join-Path $LogDir 'launcher.log'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null

function Write-LauncherLog([string]$Message) {
    "$(Get-Date -Format o) $Message" | Add-Content -Encoding UTF8 $LogPath
}

if (-not (Test-Path $ConfigPath)) { throw "Go-pilot launcher config is missing: $ConfigPath" }
$Config = Get-Content -Raw $ConfigPath | ConvertFrom-Json
if ($Channel) {
    $Config.updateChannel = $Channel
    $Config | ConvertTo-Json | Set-Content -Encoding UTF8 $ConfigPath
}

function Invoke-GoPilotWsl {
    param([Parameter(Mandatory)][string[]]$Arguments, [switch]$IgnoreExitCode)
    # Messages about what went wrong arrive on the error stream. They belong in the
    # log the person is sent to, and must not end this script.
    $ErrorActionPreference = 'Continue'
    & wsl.exe -d $Config.distro -u $Config.linuxUser --exec @Arguments 2>&1 | ForEach-Object {
        Write-Host "$_"
        Write-LauncherLog "$_"
    }
    $code = $LASTEXITCODE
    if (-not $IgnoreExitCode -and $code -ne 0) { throw "WSL command failed with exit code $code" }
    return $code
}

function Sync-InstalledAssets {
    $installer = Join-Path $Config.repoWindowsPath 'desktop\windows\Install-GoPilotApp.ps1'
    if (-not (Test-Path $installer)) {
        Write-LauncherLog "asset refresh skipped; installer not found at $installer"
        return
    }
    # A remark on the error stream is not a failure; only the exit code counts.
    $ErrorActionPreference = 'Continue'
    & powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File $installer `
        -Distro $Config.distro -LinuxUser $Config.linuxUser `
        -RepoLinuxPath $Config.repoLinuxPath -RepoWindowsPath $Config.repoWindowsPath `
        -NoDesktopShortcut 2>&1 | ForEach-Object { Write-LauncherLog "$_" }
    if ($LASTEXITCODE -ne 0) {
        throw "Go-pilot itself was changed, but its Windows part could not be refreshed. Choose `"Update Go-pilot`" again. See $LogPath"
    }
}

# Without the pause, the next start would install the version again that the
# person has just gone back from.
$PauseMarker = Join-Path $InstallDir 'updates-paused.txt'
function Set-AutoUpdate([bool]$Enabled) {
    $Config.autoUpdate = $Enabled
    $Config | ConvertTo-Json | Set-Content -Encoding UTF8 $ConfigPath
}

# Returns what git says about the installed version, or nothing.
function Read-GoPilotGit([string[]]$Arguments) {
    $ErrorActionPreference = 'Continue'
    $answer = & wsl.exe -d $Config.distro -u $Config.linuxUser --exec git -C $Config.repoLinuxPath @Arguments 2>$null
    if ($LASTEXITCODE -eq 0) { "$answer".Trim() }
}

# The launcher of an older version updates without knowing about the pause. The
# mark holds the version gone back to; a newer one means the person has updated.
function Resume-AutoUpdate {
    if (-not (Test-Path $PauseMarker)) { return }
    $commit = @(Get-Content $PauseMarker | Where-Object { $_ -match '^[0-9a-f]{40}$' })[0]
    if (-not $commit) { return }
    if ((Read-GoPilotGit @('rev-list', '--left-right', '--count', "$commit...HEAD")) -match '^0\s+[1-9]') {
        Set-AutoUpdate $true
        Remove-Item -Force $PauseMarker
    }
}

function Start-VoiceController {
    $voice = Join-Path $InstallDir 'GoPilotVoice.ps1'
    $model = Join-Path $InstallDir 'voice\models\ggml-small.en-q5_1.bin'
    if ((Test-Path $voice) -and (Test-Path $model)) {
        Start-Process powershell.exe -WindowStyle Hidden -ArgumentList @(
            '-NoLogo', '-NoProfile', '-Sta', '-ExecutionPolicy', 'Bypass', '-File', "`"$voice`""
        ) | Out-Null
    }
}

try {
    switch ($Action) {
        'Launch' {
            Resume-AutoUpdate
            if ($Config.autoUpdate) {
                try {
                    Write-LauncherLog "automatic $($Config.updateChannel) update check"
                    Invoke-GoPilotWsl -Arguments @('bash', "$($Config.repoLinuxPath)/scripts/gopilot-update.sh", '--channel', $Config.updateChannel, '--auto') | Out-Null
                    Sync-InstalledAssets
                } catch {
                    # An unavailable update service must never prevent local work.
                    Write-LauncherLog "automatic update skipped: $($_.Exception.Message)"
                }
            } else {
                # No new version, but an installation that was cut off is finished.
                Invoke-GoPilotWsl -Arguments @('bash', "$($Config.repoLinuxPath)/scripts/gopilot-update.sh", '--repair') -IgnoreExitCode | Out-Null
            }
            if ($Config.autoStartVoice) { Start-VoiceController }
            $launchArgs = @(
                'wsl.exe', '-d', $Config.distro, '-u', $Config.linuxUser, '--exec',
                'bash', "$($Config.repoLinuxPath)/scripts/gopilot-session.sh", 'attach'
            )
            if (Get-Command wt.exe -ErrorAction SilentlyContinue) {
                Start-Process wt.exe -ArgumentList $launchArgs | Out-Null
            } else {
                Start-Process wsl.exe -ArgumentList @(
                    '-d', $Config.distro, '-u', $Config.linuxUser, '--exec',
                    'bash', "$($Config.repoLinuxPath)/scripts/gopilot-session.sh", 'attach'
                ) | Out-Null
            }
        }
        'Update' {
            $code = Invoke-GoPilotWsl -Arguments @('bash', "$($Config.repoLinuxPath)/scripts/gopilot-update.sh", '--channel', $Config.updateChannel) -IgnoreExitCode
            if ($code -eq 0) {
                if (Test-Path $PauseMarker) {
                    Set-AutoUpdate $true
                    Remove-Item -Force $PauseMarker
                }
                Sync-InstalledAssets
            }
            if (-not $Silent) {
                $message = if ($code -eq 0) { 'Go-pilot is up to date.' } elseif ($code -eq 22) { "The update is not finished, because a download did not work. Check the internet connection, then choose `"Update Go-pilot`" again. See $LogPath" } else { "Update stopped with exit code $code. See $LogPath" }
                Add-Type -AssemblyName PresentationFramework
                [System.Windows.MessageBox]::Show($message, 'Go-pilot update') | Out-Null
            }
        }
        'Rollback' {
            $code = Invoke-GoPilotWsl -Arguments @('bash', "$($Config.repoLinuxPath)/scripts/gopilot-update.sh", '--rollback') -IgnoreExitCode
            # 22: the older version is active, only one of its downloads did not work.
            if ($code -in 0, 22) {
                if ($Config.autoUpdate) {
                    Set-Content -Encoding UTF8 $PauseMarker @(
                        'Rollback switched automatic updates off. "Update Go-pilot" switches them on again.'
                        Read-GoPilotGit @('rev-parse', 'HEAD')
                    )
                    Set-AutoUpdate $false
                }
                Sync-InstalledAssets
            }
            if (-not $Silent) {
                $message = if ($code -eq 0) { 'Go-pilot is back on the previous version. Automatic updates are off until you choose "Update Go-pilot".' } elseif ($code -eq 22) { "Go-pilot is back on the previous version, but one of its downloads did not work. Automatic updates are off. If something is missing, check the internet connection and choose `"Update Go-pilot`". See $LogPath" } else { "Rollback stopped with exit code $code. See $LogPath" }
                Add-Type -AssemblyName PresentationFramework
                [System.Windows.MessageBox]::Show($message, 'Go-pilot rollback') | Out-Null
            }
        }
        'Doctor' {
            $doctorArgs = @(
                'wsl.exe', '-d', $Config.distro, '-u', $Config.linuxUser, '--exec',
                'bash', "$($Config.repoLinuxPath)/scripts/oneclick-doctor.sh"
            )
            if (Get-Command wt.exe -ErrorAction SilentlyContinue) {
                Start-Process wt.exe -ArgumentList $doctorArgs | Out-Null
            } else {
                Start-Process wsl.exe -ArgumentList $doctorArgs[1..($doctorArgs.Count - 1)] | Out-Null
            }
        }
        'Voice' {
            $model = Join-Path $InstallDir 'voice\models\ggml-small.en-q5_1.bin'
            if (-not (Test-Path $model)) {
                & powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File (Join-Path $InstallDir 'Install-GoPilotVoice.ps1')
                if ($LASTEXITCODE -ne 0) { throw 'Local voice installation did not complete.' }
            }
            Start-VoiceController
        }
        'Uninstall' {
            & powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File (Join-Path $InstallDir 'Uninstall-GoPilot.ps1')
        }
    }
} catch {
    Write-LauncherLog "$Action failed: $($_.Exception.Message)"
    if (-not $Silent) {
        Add-Type -AssemblyName PresentationFramework
        [System.Windows.MessageBox]::Show($_.Exception.Message, "Go-pilot $Action failed") | Out-Null
    }
    exit 1
}
