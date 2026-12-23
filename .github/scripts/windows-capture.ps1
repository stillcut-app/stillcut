# Dot-sourced by windows-smoke.ps1 after both installed copies passed startup.
# Run helpers with the same minimal Windows environment as the installer.
function Invoke-StillcutTool([string]$Tool, [string]$Options, [int]$Seconds = 45) {
    $info = New-StillcutStartInfo $Tool $Options
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $process = [Diagnostics.Process]::Start($info)
    try {
        $stdout = $process.StandardOutput.ReadToEndAsync()
        $stderr = $process.StandardError.ReadToEndAsync()
        if (-not $process.WaitForExit($Seconds * 1000)) {
            $process.Kill()
            throw 'Fixture helper timed out.'
        }
        if ($process.ExitCode -ne 0) { throw "Fixture helper exited with code $($process.ExitCode)." }
        $null = $stderr.GetAwaiter().GetResult()
        return $stdout.GetAwaiter().GetResult()
    } finally { $process.Dispose() }
}

function Get-StillcutCodec([string]$Folder) {
    # Native static FFmpeg 8.1.3, release branch, monthly archive. Pins from
    # microsoft/winget-pkgs manifests/b/BtbN/FFmpeg/GPL/8/1/8.1.3-20261130.
    $cpu = if ($arch -ceq 'arm64') { 'winarm64' } else { 'win64' }
    $expected = @{
        win64 = '69F58130894C67902D03A475CC3FAEC8ED621118F803B32A954D430035762264'
        winarm64 = '2C33782B84F6F6693A6A850A0905CFE570CC49016514C72C4C20B71AE52BFDD8'
    }
    $stem = "ffmpeg-n8.1.3-1018-g945159fc5b-$cpu-gpl-8.1"
    $url = "https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/autobuild-2026-11-30-12-45/$stem.zip"
    $archive = Join-Path $Folder 'ffmpeg.zip'
    $curl = Join-Path $env:SystemRoot 'System32\curl.exe'
    try {
        $null = Invoke-StillcutTool $curl ('-q -fsSL --proto =https --proto-redir =https --max-time 100 --max-filesize 268435456 -o "' + $archive + '" ' + $url) 110
    } catch {
        Write-Warning 'Pinned FFmpeg archive unavailable. Video tests are skipped.'
        return $false
    }
    if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -cne $expected[$cpu]) {
        throw 'Unexpected FFmpeg archive digest. Review the pin before executing.'
    }
    $zip = [IO.Compression.ZipFile]::OpenRead($archive)
    try {
        foreach ($name in @('ffmpeg.exe', 'ffprobe.exe')) {
            $entry = $zip.GetEntry("$stem/bin/$name")
            if (-not $entry -or $entry.Length -le 0 -or $entry.Length -gt 512MB) {
                throw 'Unexpected FFmpeg archive layout.'
            }
            Assert-StillcutPE ($entry.Open()) $machine $name
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, (Join-Path $Folder $name))
        }
    } finally { $zip.Dispose() }
    $tool = Join-Path $Folder 'ffmpeg.exe'
    $devices = Invoke-StillcutTool $tool '-hide_banner -devices'
    $encoders = Invoke-StillcutTool $tool '-hide_banner -encoders'
    if ($devices -notmatch '\bgdigrab\b' -or $encoders -notmatch '\blibx264\b') {
        Write-Warning 'The native build lacks gdigrab or libx264. Video tests are skipped.'
        return $false
    }
    return $true
}

function Assert-StillcutMotion([string]$Folder, [string]$Clip) {
    $probe = Join-Path $Folder 'ffprobe.exe'
    $tool = Join-Path $Folder 'ffmpeg.exe'
    $raw = Join-Path $Folder 'decoded.rgb'
    $json = Invoke-StillcutTool $probe ('-v error -show_entries stream=codec_type,codec_name,width,height -of json "' + $Clip + '"')
    $streams = @(($json | ConvertFrom-Json).streams)
    if ($streams.Count -ne 1 -or $streams[0].codec_type -cne 'video' -or $streams[0].codec_name -cne 'h264') {
        throw 'Expected a single, silent H.264 video stream.'
    }
    # No fps filter. Count real decoded frames and require both color states.
    $decode = '-v error -nostdin -xerror -threads 1 -i "' + $Clip + '" -map 0:v:0 -an -filter_threads 1 -vf scale=160:96 -fps_mode passthrough -threads:v 1 -frames:v 720 -pix_fmt rgb24 -f rawvideo -n "' + $raw + '"'
    $null = Invoke-StillcutTool $tool $decode
    $frames = [StillcutSurface]::CheckFrames($raw)
    Remove-Item -LiteralPath $raw
    Write-Host "Verified silent H.264 $($streams[0].width)x$($streams[0].height) with $frames decoded frames and changing colors."
}

function Invoke-StillcutCapture {
    if ($env:STILLCUT_GUEST_SURFACE -cne 'disposable-chart' -or
        $env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or
        $env:GITHUB_EVENT_NAME -cne 'workflow_dispatch' -or $env:RUNNER_OS -cne 'Windows' -or
        $env:GITHUB_REF -cne "refs/heads/$env:DEFAULT_BRANCH" -or $env:GH_TOKEN -or
        $env:PACKAGE_ARCH -cnotmatch '\A(x64|arm64)\z' -or
        $env:RUNNER_ARCH -cne ($env:PACKAGE_ARCH).ToUpperInvariant()) {
        throw 'Only the hosted, token-free Windows fixture may invoke this test.'
    }
    Add-Type -AssemblyName WindowsBase
    $references = @('System.dll', 'System.Core.dll', 'System.Windows.Forms.dll', 'System.Drawing.dll',
        [Windows.Automation.AutomationElement].Assembly.Location,
        [Windows.Automation.ControlType].Assembly.Location,
        [System.Windows.Rect].Assembly.Location)
    Add-Type -Path "$PSScriptRoot\windows-surface.cs" -ReferencedAssemblies $references
    $scratch = Join-Path $env:RUNNER_TEMP ('stillcut-pattern-' + [guid]::NewGuid().ToString('N'))
    $null = New-Item -ItemType Directory -Path $scratch
    $projects = Join-Path $localData 'projects'
    if (Get-ChildItem -LiteralPath $projects -File | Where-Object { $_.Extension -in @('.png', '.mp4') }) {
        throw 'Refusing to read pre-existing project media.'
    }
    $native = 'Skipped'
    $motion = 'Skipped'
    $software = 'PNG'
    # The offline reference test is useful even on a locked or headless worker.
    [StillcutSurface]::WriteReference($scratch)
    $video = Get-StillcutCodec $scratch
    $start = New-StillcutStartInfo $exe
    $start.EnvironmentVariables['WEBVIEW2_USER_DATA_FOLDER'] = Join-Path $scratch 'WebView'
    if ($video) {
        $encoder = Join-Path $scratch 'ffmpeg.exe'
        $start.EnvironmentVariables['STILLCUT_FFMPEG'] = $encoder
        $clip = Join-Path $scratch 'reference.mp4'
        $sequence = Join-Path $scratch 'frame-%02d.png'
        $null = Invoke-StillcutTool $encoder ('-v error -nostdin -framerate 6 -i "' + $sequence + '" -threads:v 2 -c:v libx264 -pix_fmt yuv420p -n "' + $clip + '"')
        Assert-StillcutMotion $scratch $clip
        $software = 'PNG and H.264'
    }
    Write-Host "Software reference passed: $software."
    $usedWindow = $false
    $reason = [StillcutSurface]::Run($start, $projects, $video, [ref]$usedWindow)
    if ($reason) {
        Write-Warning "Native capture skipped: $reason. Only the software reference and lifecycle checks apply."
        $native = "Skipped ($reason)"
    } else {
        $native = if ($usedWindow) { 'Passed (selected window, 480x320 PNG and four colors)' }
                  else { 'Passed (visible setup button, 480x320 area PNG and four colors)' }
        if ($video) {
            $movies = @(Get-ChildItem -LiteralPath $projects -File -Filter '*.mp4')
            if ($movies.Count -ne 1) { throw 'Expected one native recording.' }
            Assert-StillcutMotion $scratch $movies[0].FullName
            $motion = 'Passed (silent H.264 and changing colors)'
        }
    }
    Write-Host "Native rendering and screenshot: $native. Native recording: $motion."
    # Emit only test statuses. Do not retain, print or publish any captured data.
    @(
        "### Stillcut Windows $arch", '',
        "- Software reference: $software passed",
        "- Native rendering and screenshot: $native",
        "- Native recording: $motion"
    ) | Out-File -FilePath $env:GITHUB_STEP_SUMMARY -Encoding utf8 -Append
}
