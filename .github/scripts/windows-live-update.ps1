# Dot-sourced by windows-smoke.ps1 on disposable Windows runners only.
# This exercises the unmodified public app, including the signed update feed.
function Test-UpdateConfirmation($Root, [string]$Expected) {
    # WebView2 can expose the release number as its own text run. Match the
    # entire confirmation sentence, including the exact version and suffix.
    $scope = [Windows.Automation.TreeScope]::Descendants
    $type = [Windows.Automation.AutomationElement]::ControlTypeProperty
    $sentence = $Expected -replace '\s+', ''
    $staticText = [Windows.Automation.PropertyCondition]::new($type, [Windows.Automation.ControlType]::Text)
    $runs = $Root.FindAll($scope, $staticText) | ForEach-Object { $_.Current.Name }
    if ((($runs -join '') -replace '\s+', '').Contains($sentence)) { return $true }
    $document = [Windows.Automation.PropertyCondition]::new($type, [Windows.Automation.ControlType]::Document)
    foreach ($view in $Root.FindAll($scope, $document)) {
        $pattern = $null
        if ($view.TryGetCurrentPattern([Windows.Automation.TextPattern]::Pattern, [ref]$pattern)) {
            $content = $pattern.DocumentRange.GetText(16384)
            if (($content -replace '\s+', '').Contains($sentence)) { return $true }
        }
    }
    return $false
}

function Invoke-UpdateButton([Diagnostics.Process]$App, [string[]]$Names, [string]$ExpectedText = '') {
    $scope = [Windows.Automation.TreeScope]::Descendants
    $buttons = [Windows.Automation.PropertyCondition]::new(
        [Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Button)
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    while ([DateTime]::UtcNow -lt $deadline) {
        Start-Sleep -Milliseconds 250
        $App.Refresh()
        if ($App.HasExited) { throw 'Stillcut exited before the update was confirmed.' }
        $window = $App.MainWindowHandle
        if ($window -eq [IntPtr]::Zero -or -not [StillcutWindow]::IsWindowVisible($window)) { continue }
        [uint32]$owner = 0
        $thread = [StillcutWindow]::GetWindowThreadProcessId($window, [ref]$owner)
        if ($thread -eq 0 -or $owner -ne $App.Id -or $App.MainModule.FileName -ne $exe) {
            throw 'Unexpected update window.'
        }
        try {
            $root = [Windows.Automation.AutomationElement]::FromHandle($window)
            $matchesName = @($root.FindAll($scope, $buttons) | Where-Object {
                $_.Current.IsEnabled -and $Names -ccontains $_.Current.Name
            })
            if ($matchesName.Count -eq 0) { continue }
            if ($matchesName.Count -ne 1) { throw 'Ambiguous update control.' }
            if ($ExpectedText -and -not (Test-UpdateConfirmation $root $ExpectedText)) {
                continue
            }
            $button = $matchesName[0]
            $label = $button.Current.Name
            $action = $button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern)
        } catch [Windows.Automation.ElementNotAvailableException] {
            continue # Wait for the next WebView document during navigation.
        }
        Write-Host "Stillcut update control: $label"
        $action.Invoke()
        return $label
    }
    if ($ExpectedText) { throw "No enabled installation control with '$ExpectedText'." }
    throw "No enabled button for $($Names -join ' or ')."
}

function Invoke-StillcutLiveUpdate {
    if ($env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or $env:STILLCUT_GUEST_SURFACE -cne 'disposable-chart' -or
        $env:GH_TOKEN -or $env:GITHUB_REPOSITORY -cne 'stillcut-app/stillcut' -or
        $env:REQUIRE_PRERELEASE -ne 'false' -or -not $env:UPGRADE_FROM) {
        throw 'Live updates require an isolated official stable-release job.'
    }
    $app = Start-StillcutFixture $exe
    if (-not [StillcutWindow]::MatchesMachine($app.Handle, $machine, $true)) {
        throw 'The update test must start from a native build.'
    }
    $null = Invoke-UpdateButton $app 'Skip'
    $null = Invoke-UpdateButton $app 'Settings'
    $null = Invoke-UpdateButton $app @(
        "Stillcut $firstVersion What$([char]0x2019)s new", "Stillcut $firstVersion Update available")
    $step = Invoke-UpdateButton $app @('Check now', 'Review update')
    if ($step -ceq 'Check now') { $null = Invoke-UpdateButton $app 'Review update' }
    $null = Invoke-UpdateButton $app 'Install and restart' "Install $version and restart?"
    if (-not $app.WaitForExit(90000) -or $app.ExitCode -ne 0) { throw 'The updater did not exit normally.' }

    # Never start the replacement ourselves. Its registration, payload hashes,
    # retained preferences and rendered controls are checked by the caller.
    $deadline = [DateTime]::UtcNow.AddSeconds(60)
    while ([DateTime]::UtcNow -lt $deadline) {
        Start-Sleep -Milliseconds 500
        $children = @(Get-Process -Name Stillcut -ErrorAction SilentlyContinue)
        if ($children.Count -eq 0) { continue }
        if ($children.Count -ne 1 -or $children[0].Id -eq $app.Id -or $children[0].MainModule.FileName -ne $exe) {
            throw 'Expected one new process in the original installation directory.'
        }
        return $children[0]
    }
    throw 'The updated app did not relaunch.'
}
