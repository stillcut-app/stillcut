# Run only through the manually dispatched workflow on a disposable GitHub VM.
# Reserve the ephemeral guest display for a verified full-screen color chart.
# No local runs, permission prompts or desktop-wide cleanup.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 3.0
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:GITHUB_EVENT_NAME -cne 'workflow_dispatch' -or
    $env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or $env:RUNNER_OS -cne 'Windows' -or
    $env:PACKAGE_ARCH -cnotmatch '\A(x64|arm64)\z' -or
    $env:RUNNER_ARCH -cne ($env:PACKAGE_ARCH).ToUpperInvariant() -or
    -not [Environment]::Is64BitProcess -or -not $env:DEFAULT_BRANCH -or
    $env:GITHUB_REF -cne "refs/heads/$env:DEFAULT_BRANCH" -or
    $env:RELEASE_TAG -cnotmatch '\Av(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\z') {
    throw 'This fixture requires a matching hosted Windows smoke runner on the default branch.'
}

$arch = $env:PACKAGE_ARCH
$machine = if ($arch -ceq 'x64') { 0x8664 } else { 0xaa64 }
$version = $env:RELEASE_TAG.Substring(1)
$assets = Join-Path $env:RUNNER_TEMP 'stillcut-release'
$setup = Join-Path $assets "Stillcut-windows-$arch.exe"
$install = Join-Path $env:LOCALAPPDATA 'Programs\Stillcut'
$exe = Join-Path $install 'Stillcut.exe'
$uninstall = Join-Path $install 'Uninstall.exe'
$registration = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Stillcut'
$shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'Stillcut.lnk'
$localData = Join-Path $env:LOCALAPPDATA 'app.stillcut.desktop'
$roamingData = Join-Path $env:APPDATA 'app.stillcut.desktop'
$webProfile = Join-Path $env:RUNNER_TEMP 'stillcut-webview'
$payload = @('Stillcut.exe', 'WebView2Loader.dll', 'WebView2-LICENSE.txt', 'WebView2-NOTICE.txt',
             'Third-party notices.txt', 'Read me.txt', 'LICENSE', 'NOTICE')

foreach ($path in @($install, $registration, $shortcut, $localData, $roamingData, $webProfile)) {
    if (Test-Path -LiteralPath $path) { throw 'Refusing a nonempty Stillcut profile.' }
}
if (Get-Process -Name Stillcut -ErrorAction SilentlyContinue) { throw 'Stillcut is already running.' }

# Check Windows itself before executing a package. A shell can run under
# emulation on Windows on ARM, so its environment alone is insufficient.
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class StillcutWindow {
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool IsWow64Process2(IntPtr process, out ushort emulated, out ushort native);
    public static bool MatchesMachine(IntPtr process, ushort expected, bool requireNative) {
        ushort emulated, native;
        return IsWow64Process2(process, out emulated, out native) && native == expected &&
               (!requireNative || emulated == 0);
    }
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] public static extern bool PostThreadMessageW(uint thread, uint msg, UIntPtr w, IntPtr l);
}
'@
$shellProcess = [Diagnostics.Process]::GetCurrentProcess()
try {
    if (-not [StillcutWindow]::MatchesMachine($shellProcess.Handle, $machine, $false)) {
        throw "The hosted Windows machine is not $arch."
    }
} finally { $shellProcess.Dispose() }

# The ZIP streams are not seekable. Read only a bounded prefix, skip the
# DOS stub and verify the PE signature, machine and optional-header magic.
function Assert-StillcutPE([IO.Stream]$Stream, [int]$MachineType, [string]$Label) {
    $reader = [IO.BinaryReader]::new($Stream)
    try {
        $dos = $reader.ReadBytes(64)
        if ($dos.Length -ne 64 -or [BitConverter]::ToUInt16($dos, 0) -ne 0x5a4d) {
            throw "Invalid DOS header in $Label."
        }
        $offset = [BitConverter]::ToUInt32($dos, 60)
        if ($offset -lt 64 -or $offset -gt 1048576) { throw "Invalid PE offset in $Label." }
        $null = $reader.ReadBytes($offset - 64)
        $pe = $reader.ReadBytes(26)
        $magic = if ($MachineType -eq 0x014c) { 0x010b } else { 0x020b }
        if ($pe.Length -ne 26 -or [BitConverter]::ToUInt32($pe, 0) -ne 0x4550 -or
            [BitConverter]::ToUInt16($pe, 4) -ne $MachineType -or
            [BitConverter]::ToUInt16($pe, 24) -ne $magic) {
            throw "Unexpected PE architecture or format in $Label."
        }
    } finally { $reader.Dispose() }
}

function Get-StillcutPayload([string]$Assets, [string]$Version, [string]$Setup) {
    $portable = Join-Path $Assets "Stillcut-windows-$arch.zip"
    $manifest = Get-Content -LiteralPath (Join-Path $assets 'SHA256SUMS')
    foreach ($file in @($setup, $portable)) {
        $pattern = '\A[0-9a-f]{64}  ' + [regex]::Escape([IO.Path]::GetFileName($file)) + '\z'
        $lines = @($manifest | Where-Object { $_ -cmatch $pattern })
        if ($lines.Count -ne 1 -or $lines[0].Substring(0, 64) -ne (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash) {
            throw 'Missing, duplicate or incorrect release checksum.'
        }
    }
    # Both installers use the same x86 NSIS bootstrap. The payload must be native.
    Assert-StillcutPE ([IO.File]::OpenRead($setup)) 0x014c 'NSIS bootstrap'
    $setupInfo = [Diagnostics.FileVersionInfo]::GetVersionInfo($setup)
    if ($setupInfo.ProductName -cne 'Stillcut' -or $setupInfo.ProductVersion -cne $version -or
        $setupInfo.FileDescription -cne "Stillcut Setup ($arch)") {
        throw 'Incorrect NSIS product identity or version.'
    }

    # Hash ZIP entries in place. Never extract paths supplied by the release.
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $hashes = @{}
    $zip = [IO.Compression.ZipFile]::OpenRead($portable)
    try {
        foreach ($entry in $zip.Entries) {
            if ([Array]::IndexOf($payload, $entry.FullName) -lt 0 -or $hashes.ContainsKey($entry.FullName) -or
                $entry.Length -le 0 -or $entry.Length -gt (180 * 1024 * 1024)) { throw 'Unexpected portable ZIP contents.' }
            if ($entry.FullName -cin @('Stillcut.exe', 'WebView2Loader.dll')) {
                Assert-StillcutPE ($entry.Open()) $machine $entry.FullName
            }
            $stream = $entry.Open()
            try { $hashes[$entry.FullName] = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash }
            finally { $stream.Dispose() }
        }
    } finally { $zip.Dispose() }
    if ($hashes.Count -ne $payload.Count) { throw 'Incomplete portable ZIP.' }
    Write-Host "Verified the Stillcut $version $arch setup and portable ZIP."
    return $hashes
}
$hashes = Get-StillcutPayload $assets $version $setup
$firstSetup = $setup
$firstVersion = $version
$firstHashes = $hashes
if ($env:UPGRADE_FROM) {
    $previous = Join-Path $assets 'previous'
    $firstVersion = $env:UPGRADE_FROM.Substring(1)
    $firstSetup = Join-Path $previous "Stillcut-windows-$arch.exe"
    $firstHashes = Get-StillcutPayload $previous $firstVersion $firstSetup
}

function New-StillcutStartInfo([string]$File, [string]$Arguments = '') {
    $info = [Diagnostics.ProcessStartInfo]::new()
    $info.FileName = $File
    $info.Arguments = $Arguments
    $info.WorkingDirectory = $env:RUNNER_TEMP
    $info.UseShellExecute = $false
    # Carry only ordinary Windows profile and runtime settings into the test.
    $info.EnvironmentVariables.Clear()
    foreach ($key in @('APPDATA','LOCALAPPDATA','USERPROFILE','USERNAME','USERDOMAIN','HOMEDRIVE','HOMEPATH',
        'SystemRoot','SystemDrive','windir','ComSpec','PATH','PATHEXT','TEMP','TMP','PUBLIC','ProgramData',
        'ProgramFiles','ProgramFiles(x86)','ProgramW6432','CommonProgramFiles','CommonProgramFiles(x86)',
        'OS','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE','PROCESSOR_IDENTIFIER')) {
        $value = [Environment]::GetEnvironmentVariable($key)
        if ($value) { $info.EnvironmentVariables[$key] = $value }
    }
    $info.EnvironmentVariables['WEBVIEW2_USER_DATA_FOLDER'] = $webProfile
    $info.EnvironmentVariables['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS'] = '--force-renderer-accessibility'
    return $info
}

function Start-StillcutFixture([string]$File, [string]$Arguments = '') {
    return [Diagnostics.Process]::Start((New-StillcutStartInfo $File $Arguments))
}

function Invoke-StillcutSetup([string]$File, [string]$Arguments) {
    $process = Start-StillcutFixture $File $Arguments
    # Wait for the installer itself. /R deliberately starts an interactive child.
    if (-not $process.WaitForExit(90000)) { throw 'Setup timed out.' }
    if ($process.ExitCode -ne 0) { throw "Setup failed with exit code $($process.ExitCode)." }
    return $process.Id
}

function Test-StillcutWebViewRuntime {
    $client = 'Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    foreach ($prefix in @('HKLM:\SOFTWARE\WOW6432Node', 'HKCU:\Software')) {
        $pv = Get-ItemPropertyValue -LiteralPath (Join-Path $prefix $client) -Name pv -ErrorAction SilentlyContinue
        if ($pv -and $pv -ne '0.0.0.0') { return $true }
    }
    return $false
}

if (-not (Test-StillcutWebViewRuntime)) {
    # Check a truly clean profile before provisioning the runtime. Never
    # remove a preinstalled runtime or alter the machine's Edge registry.
    $probe = Start-StillcutFixture $setup '/S'
    if (-not $probe.WaitForExit(30000) -or $probe.ExitCode -ne 3) {
        throw 'Setup did not stop cleanly when WebView2 was missing.'
    }
    if ((Test-Path -LiteralPath $registration) -or (Test-Path -LiteralPath $install)) {
        throw 'Setup wrote app files before WebView2 was available.'
    }
    Write-Host 'Missing-runtime check passed before WebView2 provisioning.'
    $bootstrap = Join-Path $assets 'MicrosoftEdgeWebview2Setup.exe'
    Invoke-WebRequest -UseBasicParsing -Uri 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $bootstrap
    $signature = Get-AuthenticodeSignature -LiteralPath $bootstrap
    if ($signature.Status -ne 'Valid' -or
        $signature.SignerCertificate.GetNameInfo('SimpleName', $false) -ne 'Microsoft Corporation') {
        throw 'Cannot verify the Microsoft WebView2 Runtime bootstrapper.'
    }
    $null = Invoke-StillcutSetup $bootstrap '/silent /install'
    if (-not (Test-StillcutWebViewRuntime)) { throw 'The WebView2 Runtime is unavailable.' }
}

function Assert-StillcutInstall([string]$ExpectedVersion = $version, [hashtable]$ExpectedHashes = $hashes) {
    $record = Get-ItemProperty -LiteralPath $registration
    if ($record.ManagedBy -cne 'app.stillcut.desktop' -or $record.InstallLocation -ne $install -or
        $record.DisplayVersion -cne $ExpectedVersion -or $record.DisplayName -cne 'Stillcut' -or
        $record.QuietUninstallString -ne ('"' + $uninstall + '" /S')) { throw 'Incorrect HKCU registration.' }
    if (-not (Test-Path -LiteralPath $shortcut -PathType Leaf) -or
        -not (Test-Path -LiteralPath $uninstall -PathType Leaf)) { throw 'Missing shortcut or uninstaller.' }
    $shell = New-Object -ComObject WScript.Shell
    if ($shell.CreateShortcut($shortcut).TargetPath -ne $exe) { throw 'Incorrect Start menu shortcut.' }
    foreach ($name in $payload) {
        $hash = (Get-FileHash -LiteralPath (Join-Path $install $name) -Algorithm SHA256).Hash
        if ($hash -ne $ExpectedHashes[$name]) { throw "Installer and ZIP disagree on $name." }
    }
    $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($exe)
    if ($info.ProductName -cne 'Stillcut' -or $info.ProductVersion -cne $ExpectedVersion) {
        throw 'Installed application version differs from the selected release.'
    }
    Assert-StillcutPE ([IO.File]::OpenRead($exe)) $machine 'installed app'
    Assert-StillcutPE ([IO.File]::OpenRead((Join-Path $install 'WebView2Loader.dll'))) $machine 'installed loader'
}

# Restrict accessibility queries to the launched window. Closing the Tauri
# window hides it in the tray, so ask only its verified UI thread to quit.
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName UIAutomationClient
function Assert-StillcutWindow([Diagnostics.Process]$App, [string]$ExpectedVersion = $version, [switch]$Onboarded) {
    # Keep a process handle for the exit status, including NSIS-launched apps.
    if (-not [StillcutWindow]::MatchesMachine($App.Handle, $machine, $true)) {
        throw "Stillcut did not start as a native $arch process."
    }
    $scope = [Windows.Automation.TreeScope]::Descendants
    $name = [Windows.Automation.AutomationElement]::NameProperty
    $heading = [Windows.Automation.PropertyCondition]::new($name, 'Welcome to Stillcut')
    $label = if ($Onboarded) { 'Screenshot options' } else { 'Get started' }
    $button = [Windows.Automation.PropertyCondition]::new($name, $label)
    $ready = $false
    $deadline = [DateTime]::UtcNow.AddSeconds(50)
    while ([DateTime]::UtcNow -lt $deadline) {
        $App.Refresh()
        if ($App.HasExited) { throw "Stillcut exited before rendering. Exit code $($App.ExitCode)." }
        $window = $App.MainWindowHandle
        if ($window -ne [IntPtr]::Zero -and [StillcutWindow]::IsWindowVisible($window)) {
            if ($App.MainModule.FileName -ne $exe) { throw 'Unexpected process path.' }
            try {
                $root = [Windows.Automation.AutomationElement]::FromHandle($window)
                $title = $Onboarded -or $root.FindFirst($scope, $heading)
                $start = $root.FindFirst($scope, $button)
                if ($title -and $start -and $start.Current.ControlType -eq [Windows.Automation.ControlType]::Button -and
                    -not $start.Current.IsOffscreen -and $start.Current.IsEnabled) {
                    $ready = $true
                    break
                }
            } catch [Windows.Automation.ElementNotAvailableException] {
                # WebView2 replaces its first empty document as the app loads.
            }
        }
        Start-Sleep -Milliseconds 400
    }
    if (-not $ready) { throw "Stillcut did not render the expected screen with an enabled $label button." }
    $browser = Get-CimInstance -ClassName Win32_Process -Property ProcessId -Filter "Name='msedgewebview2.exe' AND ParentProcessId=$($App.Id)"
    if (-not $browser) { throw 'No WebView2 child belongs to the installed app.' }
    [uint32]$owner = 0
    $thread = [StillcutWindow]::GetWindowThreadProcessId($window, [ref]$owner)
    if ($thread -eq 0 -or $owner -ne $App.Id -or $App.HasExited -or $App.MainModule.FileName -ne $exe) {
        throw 'Cannot verify ownership of the Stillcut window.'
    }
    if (-not [StillcutWindow]::PostThreadMessageW($thread, 0x0012, [UIntPtr]::Zero, [IntPtr]::Zero)) {
        throw 'The Stillcut UI thread did not accept WM_QUIT.'
    }
    if (-not $App.WaitForExit(15000) -or $App.ExitCode -ne 0) { throw 'Stillcut did not exit cleanly.' }
    # WebView2 tears down asynchronously. Give this profile time to release
    # its browser process before the installer's automatic relaunch.
    foreach ($child in $browser) {
        $webview = Get-Process -Id $child.ProcessId -ErrorAction SilentlyContinue
        if ($webview -and $webview.ProcessName -eq 'msedgewebview2') {
            $null = $webview.WaitForExit(10000)
        }
    }
    Write-Host "Native Stillcut $ExpectedVersion $arch rendered $label in WebView2 and exited normally."
}

$null = Invoke-StillcutSetup $firstSetup '/S'
Assert-StillcutInstall $firstVersion $firstHashes
Assert-StillcutWindow (Start-StillcutFixture $exe) $firstVersion

$marker = [guid]::NewGuid().ToString()
$preserve = @(
    (Join-Path $install 'smoke-unmanaged.txt'),
    (Join-Path $localData 'projects\smoke-project.txt'),
    (Join-Path $roamingData 'smoke-preferences.txt')
)
foreach ($file in $preserve) {
    if (Test-Path -LiteralPath $file) { throw 'Unexpected pre-existing fixture file.' }
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($file)) | Out-Null
    [IO.File]::WriteAllText($file, $marker)
}
function Assert-StillcutData {
    foreach ($file in $preserve) {
        if ([IO.File]::ReadAllText($file) -cne $marker) { throw 'Setup modified a user-owned fixture.' }
    }
}

$live = $env:LIVE_UPDATE -eq 'true'
if ($live) {
    . "$PSScriptRoot\windows-live-update.ps1"
    $restarted = Invoke-StillcutLiveUpdate
} else {
    # Check the passive NSIS flags before the candidate is in the public feed.
    $setupId = Invoke-StillcutSetup $setup '/P /UPDATE /R'
    $child = Get-CimInstance -ClassName Win32_Process -Property ProcessId -Filter "Name='Stillcut.exe' AND ParentProcessId=$setupId"
    if (@($child).Count -ne 1 -or -not $child) { throw 'The installer did not relaunch one Stillcut instance.' }
    $restarted = [Diagnostics.Process]::GetProcessById($child.ProcessId)
}
Assert-StillcutInstall
Assert-StillcutData
Assert-StillcutWindow $restarted -Onboarded:$live

# Exercise the exact installed copy after reinstall. An unavailable interactive
# session can skip the chart test, never a failed capture after it starts.
. "$PSScriptRoot\windows-capture.ps1"
$coverageFailure = $null
try { Invoke-StillcutCapture }
catch { $coverageFailure = $_ }
Assert-StillcutData

function Remove-StillcutFixture {
    $null = Invoke-StillcutSetup $uninstall '/S'
    # NSIS hands off to a temporary copy so it can remove its own executable.
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    while ((Test-Path -LiteralPath $registration) -and [DateTime]::UtcNow -lt $deadline) {
        Start-Sleep -Milliseconds 300
    }
    $removed = @($registration, $uninstall) + @($payload | ForEach-Object { Join-Path $install $_ })
    foreach ($path in $removed) {
        if (Test-Path -LiteralPath $path) { throw 'Uninstall left a managed file or registration.' }
    }
    Assert-StillcutData
}
Remove-StillcutFixture
if (Test-Path -LiteralPath $shortcut) { throw 'Uninstall left the original Start menu shortcut.' }

# If the shortcut is replaced after installation, preserve it just like the
# other fixture-owned files. The hosted runner is discarded after the job.
$null = Invoke-StillcutSetup $setup '/S'
Assert-StillcutInstall
$shell = New-Object -ComObject WScript.Shell
$alternative = $shell.CreateShortcut($shortcut)
$alternative.TargetPath = $preserve[0]
$alternative.Save()
$before = (Get-FileHash -LiteralPath $shortcut).Hash
Remove-StillcutFixture
if (-not (Test-Path -LiteralPath $shortcut) -or (Get-FileHash -LiteralPath $shortcut).Hash -ne $before) {
    throw 'Uninstall changed the user-replaced shortcut.'
}
$mode = if ($live) { 'in-app' } else { 'passive' }
Write-Host "Fresh install, $mode update $firstVersion to $version, restart, uninstall, data and shortcut retention passed."
if ($coverageFailure) { throw $coverageFailure }
