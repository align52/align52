# host\scripts\smoke.ps1: what smoke.sh proves on the Mac, as far as it is built for Windows. It starts the built app on a temporary data folder, passive (it takes no keyboard and uses a clipboard
# of its own), with a core that has the fixture agent, drives it only through its debug channel (one command per
# line on standard input), and says PASS or FAIL for:
#   - a core ten seconds slow to start: quitting while it starts leaves nothing running (a launch of its own, first),
#     and the window does not wait for it (the main launch, whose page has the core once it is there);
#   - the core starting and the host reaching it over its pipe, the workspace page running and having the core's
#     records through the bridge, the first start's welcome coming by itself, its three steps walked into the empty
#     window with one folder key, a
#     folder becoming a workspace, a terminal with the system's shell answering what is typed into it; closing a
#     terminal: a program running in it named in the countdown, an idle shell closed without a question;
#   - New session (Ctrl+N): choosing a project starts an agent whose tab and sidebar row carry its mark from the start,
#     waiting at Idle ("Waiting for a prompt") until its first prompt starts a turn;
#   - a thought end to end: typed in the project Composer and sent to the open folder, the fixture agent working in a
#     terminal of the workspace, its folder-trust prompt and its question in the pane's strip, the
#     question answered as the global shortcut answers it, its result marked; then runs in a copy of the project
#     of their own: clean idle changes automatically kept, Review changes in a result pane, and Discard reversing them;
#   - previews beside a terminal: a page of the project and a local web address in a frame, and what a frame is
#     held to (host\src\frames.rs), tried by the page the Mac's check uses (frame-probe.html);
#   - the tray icon and global capture in the workspace.
#   - the capture key and the keys that answer a question from any app, and the app quitting with nothing left running.
#   pwsh host\scripts\build.ps1 -Fixtures
#   pwsh host\scripts\smoke.ps1
# The runs need git, the previews Node (for the check's own web server); without one, that part is said and not
# run. What smoke.sh checks beyond this (speech, splits, the sheets, Settings, pictures) is not here yet:
# scripts\winvm\README.md, "The smoke script".
param(
    [string]$Target = $(if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'aarch64' } else { 'x86_64' }),
    [string]$App = (Join-Path (Split-Path $PSScriptRoot -Parent) "target\$Target-pc-windows-msvc\release\Align52"),
    [string]$Core = (Join-Path (Split-Path $PSScriptRoot -Parent) 'binaries\fixtures\align52.exe'),
    [int]$Seconds = 420,
    [string]$Shots = ''
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../../scripts/test-folder.ps1')
$tmp = Get-FixtureFolder 'align52-smoke'
try {
New-Item -ItemType Directory -Force "$tmp\data", "$tmp\project", "$tmp\agents" | Out-Null
$failed = 0
function Pass($what) { Write-Host "PASS $what" }
function Fail($what, $why = '') { Write-Host "FAIL $what$(if ($why) { ": $("$why".Replace("`n", ' | '))" })"; $script:failed++ }
function Note($what) { Write-Host "NOTE  $what" }

# The fixture agent as the core finds one and as a person types it into a shell: the fixture core under the agent's
# names, in a folder at the front of the app's PATH, which its core and every terminal inherit.
Copy-Item $Core "$tmp\agents\fixture-agent.exe"
Copy-Item $Core "$tmp\agents\fixture.exe"
# The project is a git repository with one commit, so a run can work in a copy of it (Keep and Discard). git reads
# no configuration but the check's own, for as long as the check runs: whoever called it has their own back after
# (scripts\winvm\host.ps1 asks git about the checkout next, whose line endings the machine's configuration says).
$git = [bool](Get-Command git -ErrorAction SilentlyContinue)
$gitWas = $env:GIT_CONFIG_GLOBAL, $env:GIT_CONFIG_NOSYSTEM
$env:GIT_CONFIG_GLOBAL = "$tmp\gitconfig"
$env:GIT_CONFIG_NOSYSTEM = '1'
if ($git) {
    Set-Content "$tmp\gitconfig" "[user]`n`tname = Smoke`n`temail = smoke@example.com`n[init]`n`tdefaultBranch = main`n[core]`n`tautocrlf = false"
    Set-Content "$tmp\project\README" 'smoke'
    Set-Content "$tmp\project\.gitignore" '*.log'
    git -C "$tmp\project" init -q; git -C "$tmp\project" add README .gitignore; git -C "$tmp\project" commit -qm 'Start'
    if ($LASTEXITCODE -ne 0) { Fail "the project's repository"; $git = $false }
}
# What the host would have the system open goes to a file instead: nothing is opened on this machine.
Set-Content "$tmp\opener.cmd" "@echo %* >> `"$tmp\opened`""
Set-Content "$tmp\opened" '' -NoNewline

. (Join-Path $PSScriptRoot 'app.ps1')
$build = (Get-Content (Join-Path (Split-Path $Core -Parent) 'build.txt') -Raw).Trim()
# A core slow to start, as a first start's can be (its new copy looked at by a virus scanner, a slow disk), as smoke.sh
# has it: a stand-in (slow-core.rs) that waits SMOKE_CORE_DELAY seconds (none unless a launch sets it) and then runs the
# core SMOKE_CORE names, a copy of the fixture core, with what it was given, for as long as that runs (Windows has no
# exec). It is built with the fixtures (build.ps1), or here when rustc is on the PATH. The app copies it into its data
# folder and starts it from there; the core it runs is under this run's folder, where what is left running is looked
# for.
$slow = $null
$built = Join-Path (Split-Path $Core -Parent) 'slow-core.exe'
if (Test-Path $built) { $slow = $built }
elseif (Get-Command rustc -ErrorAction SilentlyContinue) {
    $null = rustc -O -o "$tmp\slow-core.exe" "$PSScriptRoot\slow-core.rs" 2>&1
    if ($LASTEXITCODE -eq 0) { $slow = "$tmp\slow-core.exe" }
}
if ($slow) {
    New-Item -ItemType Directory -Force "$tmp\fixture-core" | Out-Null
    Copy-Item $Core "$tmp\fixture-core\align52.exe"
    # Told to quit at the second second of a launch of its own, its core ten seconds slow: the app ends, and 12 s after
    # the launch nothing runs from its folder (the stand-in, ended before it ran the core, is the only thing that would
    # start one).
    New-Item -ItemType Directory -Force "$tmp\early" | Out-Null
    $launched = Get-Date
    Start-App (Join-Path $App 'align52-app.exe') @{
        ALIGN52_PASSIVE = '1'
        ALIGN52_DATA = "$tmp\early"
        ALIGN52_CORE_EXE = $slow
        ALIGN52_CORE_BUILD = $build
        SMOKE_CORE_DELAY = '10'
        SMOKE_CORE = "$tmp\fixture-core\align52.exe"
        CLAUDE_CONFIG_DIR = "$tmp\no-history\claude"
        CODEX_HOME = "$tmp\no-history\codex"
    } 60
    Start-Sleep -Seconds 2
    Send 'quit'
    $ended = $proc.WaitForExit(10000)
    # The app alone: a core it started, or the stand-in, would be seen left running.
    if (-not $ended) { $proc.Kill($false) }
    $rest = 12 - ((Get-Date) - $launched).TotalSeconds
    if ($rest -gt 0) { Start-Sleep -Milliseconds ([int]($rest * 1000)) }
    $left = @(Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith("$tmp\early", [StringComparison]::OrdinalIgnoreCase) })
    # With no desktop (session 0) the app takes the quit and its event loop never ends (as below, "the app quits when
    # told"): there only what is left running counts.
    $desk = [Diagnostics.Process]::GetCurrentProcess().SessionId -ne 0
    if (($ended -or -not $desk) -and -not $left.Count) { Pass "told to quit two seconds into a core's ten-second start, $(if ($ended) { 'the app ends' } else { 'the app gives the start up (no desktop here: its end is not waited for)' }), and nothing runs from its folder after or starts there" } else { Fail 'quit while the core starts' "the app ended when told: $ended; running from its folder 12 s after the launch: $(($left | ForEach-Object Name) -join ', ')"; $left | Stop-Process -Force -ErrorAction SilentlyContinue }
} else { Note 'no rustc here to build the slow core''s stand-in: the app starts with the fixture core as it is, and a core slow to start is not tried' }

# Its first start's core is slow too, through the stand-in: ten seconds pass before it listens.
Start-App (Join-Path $App 'align52-app.exe') @{
    ALIGN52_PASSIVE = '1'
    ALIGN52_DATA = "$tmp\data"
    ALIGN52_PICK = "$tmp\project"
    ALIGN52_OPEN = "$tmp\opener.cmd"
    ALIGN52_CORE_EXE = $(if ($slow) { $slow } else { $Core })
    ALIGN52_CORE_BUILD = $build
    SMOKE_CORE_DELAY = $(if ($slow) { '10' } else { '0' })
    SMOKE_CORE = "$tmp\fixture-core\align52.exe"
    PATH = "$tmp\agents;$env:PATH"
    GIT_CONFIG_GLOBAL = "$tmp\gitconfig"
    GIT_CONFIG_NOSYSTEM = '1'
    # No agent's history to offer, so that the first start is the same on every machine (as smoke.sh gives it).
    CLAUDE_CONFIG_DIR = "$tmp\no-history\claude"
    CODEX_HOME = "$tmp\no-history\codex"
} $Seconds

# Waits until a page expression's value contains $want; what it last was is kept for the failure's line.
function Has($expr, $want, $seconds = 10, $page = 'workspace') {
    $until = (Get-Date).AddSeconds($seconds)
    do {
        $script:last = "$(Js $expr 3 $page)"
        if ($last.Contains($want)) { return $true }
        Start-Sleep -Milliseconds 300
    } while ((Get-Date) -lt $until)
    $false
}
# What a selector's element says, as an expression; a line typed into the shown terminal; a key pressed on an
# element (the strip's and a sheet's keys act on what has the keyboard); a field of the thought with these words.
function Text($selector) { "(document.querySelector('$selector')?.innerText ?? '')" }
function Line($line) { $null = Js "(__ws.type('$line'), 1)"; Start-Sleep -Milliseconds 400 }
# A long project brief can scroll the first banner out of ConPTY's buffer. Wait for the task at
# the end of the brief, then ask the fixture for a reply that differs from its echoed input.
function FixtureReady($task) {
    if (-not (Has '__ws.text()' $task 10)) { return $false }
    Line 'env:ALIGN52_PASSIVE'
    Has '__ws.text()' 'ALIGN52_PASSIVE=' 10
}
function Press($selector, $key, $control = 'false', $shift = 'false') { $null = Js "(t => (t?.focus(), t?.dispatchEvent(new KeyboardEvent('keydown', { key: '$key', bubbles: true, cancelable: true, ctrlKey: $control, shiftKey: $shift })), !!t))(document.querySelector('$selector'))" }
function Thought($words, $field) { "String([...__ws.records.thoughts.values()].find(t => t.text === '$words')?.$field)" }
function Call($name, $json) { Send "call $name $json"; $null = Until "`"event`":`"reply`",`"name`":`"$name`"" 5 }
# A thought captured for the project as a client sends one.
function Run($words) { $null = Js "(__ws.call('thought.capture', { id: __ws.uuid7(), text: '$words', strokes: [], source: 'typed', project_id: '$project' }), 1)" }
function Js-Path($path) { $path.Replace('\', '\\') }
# Whether the app has said a line with this text in it, now or within $seconds.
function Seen($text, $seconds = 0) {
    $until = (Get-Date).AddSeconds($seconds)
    do {
        $line = $null
        while ($lines.TryDequeue([ref]$line)) { $seen.Add($line) }
        if ($seen | Where-Object { $_.Contains($text) }) { return $true }
        Start-Sleep -Milliseconds 200
    } while ((Get-Date) -lt $until)
    $false
}
$shotDesk = $false
if ($Shots) {
    New-Item -ItemType Directory -Force $Shots | Out-Null
    if ([Diagnostics.Process]::GetCurrentProcess().SessionId -ne 0) {
        try {
            Add-Type -AssemblyName System.Drawing
            Add-Type -AssemblyName System.Windows.Forms
            if (-not ('Align52Smoke.ShotWin32' -as [type])) {
                Add-Type -Namespace Align52Smoke -Name ShotWin32 -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out Rect rect);
[DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hWnd, int attr, out Rect rect, int size);
public struct Rect { public int Left, Top, Right, Bottom; }
'@
            }
            $null = [Align52Smoke.ShotWin32]::SetProcessDPIAware()
            $shotDesk = $true
        } catch {
            $shotDesk = $false
        }
    }
}
function Shot([string]$name, [string]$page = 'workspace') {
    if (-not $Shots) { return }
    $file = Join-Path $Shots "$name.png"
    Start-Sleep -Milliseconds 350
    # Ask the web view itself first (CapturePreview, as smoke.sh does): it pictures the app's window cleanly even when
    # the run is passive behind another window or system notifications. Fall back to the window's screen rectangle if needed.
    Send "snapshot $page $file"
    $snap = Until '"event":"snapshot"' 5
    if ($snap -and $snap.Contains('"ok":true') -and (Test-Path $file) -and (Get-Item $file).Length -gt 0) { return }
    if ($shotDesk -and $page -eq 'workspace') {
        try {
            Send 'state'
            $stLine = Until '"event":"state"' 3
            $rect = $null
            if ($stLine) {
                $st = ConvertFrom-Json $stLine
                if ($st.workspace) {
                    $hwnd = [IntPtr][long]$st.workspace
                    $r = New-Object Align52Smoke.ShotWin32+Rect
                    $hr = [Align52Smoke.ShotWin32]::DwmGetWindowAttribute($hwnd, 9, [ref]$r, 16)
                    if ($hr -ne 0) { $null = [Align52Smoke.ShotWin32]::GetWindowRect($hwnd, [ref]$r) }
                    $w = $r.Right - $r.Left; $h = $r.Bottom - $r.Top
                    if ($w -gt 50 -and $h -gt 50) {
                        $screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
                        $x = [Math]::Max($screen.Left, $r.Left)
                        $y = [Math]::Max($screen.Top, $r.Top)
                        $rw = [Math]::Min($screen.Right, $r.Right) - $x
                        $rh = [Math]::Min($screen.Bottom, $r.Bottom) - $y
                        if ($rw -gt 50 -and $rh -gt 50) {
                            $rect = New-Object System.Drawing.Rectangle($x, $y, $rw, $rh)
                        }
                    }
                }
            }
            if (-not $rect) { $rect = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds }
            $bmp = New-Object System.Drawing.Bitmap($rect.Width, $rect.Height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
            $gfx = [System.Drawing.Graphics]::FromImage($bmp)
            try {
                $gfx.CopyFromScreen($rect.Location, [System.Drawing.Point]::Empty, $rect.Size)
                $bmp.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
            } finally {
                $gfx.Dispose()
                $bmp.Dispose()
            }
        } catch {}
    }
}
$fixture = $null

try {
    # Neither the window nor the page's word that it has drawn waits for the slow core. Judged by cause, as smoke.sh
    # does, not by the clock: the window is shown before the core is there, by the page's word or by the host's fallback
    # 3 s after the window is made (on a slow machine the page itself takes longer than that), and the page's word
    # reaches the host before the core is there. 5 s is only a net for the window.
    $ready = { [bool]($seen | Where-Object { $_.Contains('"event":"ready"') }) }
    if ($slow) {
        # The app's lines in order until the window and the page's word are both said, or the core is there.
        $until = (Get-Date).AddSeconds(12)
        while ((Get-Date) -lt $until -and -not (& $ready) -and -not (($seen | Where-Object { $_.Contains('"event":"window"') }) -and ($seen | Where-Object { $_.Contains('"event":"page-ready"') }))) {
            $null = Until '"event":"(window|page-ready|ready)"' 1
        }
        $at = { param($what) for ($k = 0; $k -lt $seen.Count; $k++) { if ($seen[$k].Contains("`"event`":`"$what`"")) { return $k } }; -1 }
        $core = & $at 'ready'
        $first = { param($k) $k -ge 0 -and ($core -lt 0 -or $k -lt $core) }
        $window = $seen | Where-Object { $_.Contains('"event":"window"') } | Select-Object -First 1
        $page = $seen | Where-Object { $_.Contains('"event":"page-ready"') } | Select-Object -First 1
        $ms = if ("$window" -match '"ms":(\d+)') { [int]$Matches[1] }
        $by = if ("$window" -match '"by":"(\w+)"') { $Matches[1] }
        $said = if ("$page" -match '"ms":(\d+)') { [int]$Matches[1] }
        $windowFirst = & $first (& $at 'window')
        $pageFirst = & $first (& $at 'page-ready')
        Shot 'core-starting'
        if ($windowFirst -and $pageFirst -and $ms -and $ms -le 5000) { Pass "with a core ten seconds slow to start, the window is shown before it is there ($ms ms after the launch, by the $by), and the page said it had drawn before it too ($said ms)" } else { Fail 'the window does not wait for the core' "the window: $(if ($ms) { "shown by the $by at $ms ms" } else { 'not shown' }), before the core: $windowFirst; the page said it had drawn: $(if ($said) { "at $said ms" } else { 'never' }), before the core: $pageFirst" }
    }
    # The first start of the web view on a machine takes its time.
    if ((& $ready) -or (Until '"event":"ready"' 45)) { Pass 'the core starts and the host reaches it over its pipe' } else { Fail 'the core starts and the host reaches it' }
    Send 'call core.status {}'
    $status = Until '"event":"reply"' 5
    if ($status -match '"terminals":0') { Pass 'the core answers the host: no terminal runs' } else { Fail "the core answers the host: $status" }
    # The page runs once its window exists; over SSH there is no desktop to show it on.
    $page = $null
    for ($i = 0; $i -lt 10 -and $page -ne 'object'; $i++) { $page = Js 'typeof __ws' 2 }
    if ($page -eq 'object') { Pass 'the workspace page runs in its web view' } else { Fail "the workspace page runs in its web view (it said: $page)" }
    $project = $null
    if ($page -eq 'object') {
        if (Has "String(__ws.records.prefs !== undefined && __ws.records.projects !== undefined)" 'true' 6) { Pass 'the page has the core''s records through the bridge' } else { Fail "the page has the core's records (it said: $last)" }
        # First start (ui/src/workspace/welcome.tsx), as smoke.sh tries it: with no agent's history to offer, the welcome
        # comes by itself before the empty window, one step in view (the projects, the agents and
        # talking instead of typing), each of which can be skipped; after the last, the empty window shows with
        # one folder key. (Compared in the page: what the app prints is read here in the console's code page.)
        $stepnow = "(w => w ? w.querySelector('.wc-m').getAttribute('aria-label') + '|' + w.querySelector('h1').childNodes[0].textContent : 'none')(document.querySelector('.welcome .wc'))"
        $firstStep = "(w => w ? w.querySelector('.wc-m').getAttribute('aria-label') + ' ' + /^Open a project/.test(w.querySelector('h1').textContent) + ' ' + !document.querySelector('.home:not(.row)') + ' ' + String(__ws.ui.sheet) + ' ' + __ws.records.prefs.get('setup_hidden')?.value : 'none')(document.querySelector('.welcome .wc'))"
        if (Has $firstStep 'Step 1 of 3 true true null false' 10) {
            Pass 'with no agent''s history, the first start shows the welcome by itself before the empty window: its first step, the projects, no sheet over it, and that the first start was seen is written down'
        } else { Fail 'the first start''s welcome' "it said: $last" }
        $walked = $true
        foreach ($want in 'Step 2 of 3|Your agents', 'Step 3 of 3|Talk instead of typing') {
            $null = Js "(document.querySelector('.welcome .wc-skip')?.click(), 1)"
            if (-not (Has $stepnow $want 5)) { $walked = $false; Fail 'the welcome''s three steps are walked' "it did not reach $want; it said: $last"; break }
        }
        if ($walked) {
            $null = Js "(document.querySelector('.welcome .wc-skip')?.click(), 1)"
            if ((Has (Text '.empty-window') 'Open a folder' 5) -and "$(Js "document.querySelectorAll('.empty-window button').length" 2)" -eq '1') {
                Pass 'the welcome finishes in the empty window with one folder key'
            } else { Fail 'empty window after the welcome''s last step' "it said: $last" }
        }
        # A core built with its fixtures detects its agents when asked, as a normal one does at start.
        Call 'put' '{"c":"prefs","id":"agent","patch":"fixture"}'
        Call 'agents.detect' '{}'
        $null = Js "(__ws.menu.dry = true, 1)"
        Shot 'home'
        if ("$(Js "document.querySelectorAll('.side .spark,.side .glyph').length" 2)" -eq '0') { Pass 'the sidebar has no decorative shapes' } else { Fail 'sidebar decoration' }
        if ("$(Js "String(isSecureContext && typeof navigator.mediaDevices?.getUserMedia === 'function')" 2)" -eq 'true') { Pass 'the workspace page may ask for the microphone (secure, with getUserMedia)' } else { Fail 'the workspace page offers getUserMedia' }
        # A folder as a workspace, and in it a terminal with the system's shell, typed into.
        $null = Js "(__ws.call('project.add', { id: __ws.uuid7(), folder: '$(Js-Path "$tmp\project")' }), 1)"
        for ($i = 0; $i -lt 10 -and -not $project; $i++) { $project = Js "[...__ws.records.projects.values()].find(p => p.kind === 'folder')?.id ?? ''" 2 }
        if ($project) { Pass 'a folder becomes a workspace' } else { Fail 'a folder becomes a workspace' }
        $null = Js "(__ws.show('$project'), __ws.command('new-terminal'), 1)"
        $terminal = $null
        for ($i = 0; $i -lt 15 -and -not $terminal; $i++) {
            Start-Sleep -Milliseconds 400
            $terminal = Js "[...__ws.records.terminals.values()].find(t => t.state === 'running')?.id ?? ''" 2
        }
        if ($terminal) { Pass 'New Terminal starts the system''s shell' } else { Fail 'New Terminal starts the system''s shell' }
        if ($terminal) {
            # The command prompt reckons: the answer is nowhere in what was typed.
            Line 'set /a 6*7'
            if (Has "(__ws.text().match(/^42/m) ?? ['no'])[0]" '42' 6) { Pass 'the shell is typed into and answers' } else { Fail 'the shell is typed into and answers' (Js '__ws.text()' 2) }
            $pop = "document.querySelector('.project-tab button.x')"
            $null = Js "($pop.click(), 1)"
            $boardWindow = "ws-plan-$project"
            if (Has "String(!!document.querySelector('.pb-workspace[aria-label=`"Board of pages`"]'))" 'true' 12 $boardWindow) {
                Send "eval $boardWindow __ws.call('host.window',{do:'close'})"
                if (Has "String(!!document.querySelector('.tab[data-id=project]') && document.activeElement === __ws.engines.get('$terminal')?.term.textarea)" 'true' 12) {
                    Line 'set /a 11*7'
                    if (Has "(__ws.text().match(/^77/m) ?? ['no'])[0]" '77' 6) { Pass 'Project folds back from its own window and the same terminal accepts typing' } else { Fail 'typing after folding Project' $last }
                } else { Fail 'folded Project and terminal focus' $last }
            } else { Fail 'detached Project window' $last }
            # The fixture agent is on the PATH of the terminals, as a tool a person installed is.
            Line 'where fixture-agent'
            if (Has "__ws.text().replace(/\s+/g, '')" "$tmp\agents\fixture-agent.exe" 6) { Pass 'a terminal finds the fixture agent on its PATH' } else { Fail 'a terminal finds the fixture agent on its PATH' (Js '__ws.text()' 2) }
            # A program in front in the shell: closing its tab asks, naming it as the core says it (terminal.runs; on
            # Windows a program as a person types it, PING for PING.EXE). Ctrl+Backspace there stops the session.
            Line 'ping -n 600 127.0.0.1'
            if (-not (Has "__ws.call('terminal.runs', { id: '$terminal' }).then(r => r.state + ' ' + r.what.join(','))" 'running PING' 8)) { Fail 'the core says what runs in the shell' $last }
            $null = Js "(__ws.command('close-tab'), 1)"
            $cdLabel = Has "document.querySelector('.ending-row')?.getAttribute('aria-label') ?? ''" 'PING' 5
            $cdText = (Has (Text '.ending-row') 'PING' 5) -and $last.Contains('Undo') -and $last.Contains('Close now')
            if ($cdLabel -and $cdText) { Pass 'the close countdown names PING' } else { Fail 'the close countdown' $last }
            Shot 'close-countdown'
            $null = Js "(document.querySelector('.ending-row .btn')?.click(), 1)"
            if (Has "__ws.call('terminal.runs', { id: '$terminal' }).then(r => r.state + ' ' + r.what.join(','))" 'running PING' 5) {
                Pass 'Undo in the close countdown keeps PING running'
            } else { Fail 'Undo kept PING alive' $last }
            $null = Js "(__ws.command('close-tab'), 1)"
            if (-not (Has (Text '.ending-row') 'Close now' 5)) { Fail 'the close countdown again' $last }
            Press '.ending-row button' 'Backspace' 'true'
            if (Has "__ws.records.terminals.get('$terminal')?.state ?? ''" 'exited' 8) { Pass 'Ctrl+Backspace in it stops the session' } else { Fail 'stopping from the countdown' $last }
            # A shell with nothing running in it closes at once, by its key and by its row's cross in the sidebar, and ends.
            foreach ($how in 'key', 'cross') {
                $idle = Js "__ws.newTerminal('$project')" 5
                if (-not (Has "__ws.call('terminal.runs', { id: '$idle' }).then(r => r.state)" 'idle' 10)) { Fail 'the core says a new shell is idle' $last }
                $close = if ($how -eq 'key') { "(__ws.focusSession('$idle'), __ws.command('close-tab'), 1)" } else { "(document.querySelector(`".srow[data-id='$idle'] > .x`")?.click(), 1)" }
                $null = Js $close
                Start-Sleep -Milliseconds 500
                $gone = Js "String(!__ws.ui.sheet && !__ws.L.tabs(__ws.layout('$project')).includes('$idle') && !__ws.layout('$project').background.includes('$idle'))" 3
                if ("$gone" -eq 'true' -and (Has "__ws.records.terminals.get('$idle')?.state ?? ''" 'exited' 5)) { Pass "closing a shell with nothing running in it by its $how asks nothing, takes its tab away and ends it" } else { Fail "closing an idle shell by its $how" "no sheet, no tab: $gone; its state: $last; the sheet: $(Js (Text '.sheet') 2)" }
            }
        }
    }

    if ($project) {
        # ——— New session (Ctrl+N): choosing a project starts an agent whose tab and sidebar row carry its mark,
        # waiting at Idle ("Waiting for a prompt") until its first prompt starts a turn.
        $null = Js "(window.smokePriorTerminals = new Set(__ws.records.terminals.keys()), __ws.command('new-task'), 1)"
        if ((Has "String(!!document.activeElement?.closest('#session-menu:popover-open') && !document.querySelector('.sheet'))" 'true' 6) -and (Has (Text '#session-menu') 'Fixture agent' 5)) {
            Pass 'New session opens the project and agent menu above the workspace'
            Shot 'new-session-menu'
        } else { Fail 'New session opens' $last }
        $null = Js "(document.querySelector('#session-menu .session-project')?.click(), 1)"
        if ((Has "document.querySelector('#session-menu')?.getAttribute('aria-label') + ' ' + (document.querySelector('#session-menu button[value=`"$project`"]')?.textContent ?? '')" "Choose project project" 5)) {
            $null = Js "(document.querySelector('#session-menu button[value=`"$project`"]')?.click(), 1)"
            if (Has "document.querySelector('#session-menu')?.getAttribute('aria-label') + ' ' + !!document.querySelector('#session-menu button[value=fixture]')" 'New session true' 5) {
                $null = Js "(document.querySelector('#session-menu button[value=fixture]')?.click(), 1)"
                Pass 'choosing a project in New session starts the chosen agent in a terminal there'
            } else { Fail 'New session returns to agents' $last }
        } else { Fail 'New session lists projects' $last }
        if (Has "String(!!__ws.current()?.id && !smokePriorTerminals.has(__ws.current().id) && __ws.records.terminals.get(__ws.current().id)?.agent === 'fixture')" 'true' 12) {
            $ns = Js '__ws.current().id' 2
            if (Has "String(!!document.querySelector('.tab[data-id=`"$ns`"] .st.of svg.amark') && !!document.querySelector('.row.s[data-id=`"$ns`"] .st.of svg.amark'))" 'true' 6) {
                Pass 'the session''s terminal tab and sidebar row carry the agent''s mark from the start'
            } else { Fail 'agent mark on tab and sidebar' $last }
            if ((Has "(s => s ? s.adopted + ' ' + s.state + ' ' + s.turn : 'none')([...__ws.records.sessions.values()].find(s => s.terminal_id === '$ns'))" 'true idle 0' 12) -and (Has "String(!document.querySelector('.tab[data-id=`"$ns`"] svg.amark[data-working]') && !document.querySelector('.row.s[data-id=`"$ns`"] svg.amark[data-working]') && document.querySelector('.row.s[data-id=`"$ns`"]')?.innerText.includes('Waiting for a prompt'))" 'true' 6)) {
                Pass 'a session started without a task leaves Starting for Idle and says Waiting for a prompt with a still mark'
                Shot 'waiting-session'
            } else { Fail 'waiting session' $last }
            if (Has '__ws.text()' 'fixture-agent' 12) {
                Line 'First prompt'
                if ((Has "(s => s ? s.state + ' ' + s.turn + ' ' + (__ws.records.thoughts.get(s.thought_id ?? '')?.text ?? '') : 'none')([...__ws.records.sessions.values()].find(s => s.terminal_id === '$ns'))" 'working 1 First prompt' 12) -and (Has "document.querySelector('.tab[data-id=`"$ns`"] .lbl')?.textContent ?? ''" 'First prompt' 6)) {
                    Pass 'the first prompt typed into a waiting session creates its first thought and starts a turn'
                } else { Fail 'first prompt starts a turn' $last }
                Line 'event:turn_finished:Ready from terminal.'
                if (-not (Has "String([...__ws.records.results.values()].some(r => r.summary === 'Ready from terminal.'))" 'true' 10)) { Fail 'the waiting session''s first turn finishes' $last }
            }
            $null = Js "(__ws.call('terminal.stop', { id: '$ns' }), 1)"
            if (Has "__ws.records.terminals.get('$ns')?.state ?? ''" 'exited' 8) {
                $null = Js "(__ws.focusSession('$ns'), __ws.command('close-tab'), 1)"
            }
        } else { Fail 'New session opens a terminal for the agent' $last }

        # Open the task field in the fixture project.
        $null = Js "(() => { if (__ws.ui.sheet) __ws.dismiss(); __ws.show('$project'); __ws.open({kind:'capture',session:''}); return true; })()"
        $field = "document.querySelector('.sheet #capture-input')"
        if (-not (Has "String(!!$($field)?.offsetWidth)" 'true' 8)) { Fail 'the task Composer opens' $last }
        # Project Composer agent control: focus Composer first so its foot shows, then check chip & picker.
        $null = Js "(document.querySelector('.sheet textarea')?.focus(), 1)"
        $capCheck = "(a => String(!!a && a.dataset.agent === 'fixture' && !!a.querySelector('.amark') && a.title === 'Agent for the next task: Fixture agent' && a.getAttribute('aria-label') === 'Choose agent, Fixture agent' && !document.querySelector('.hx .list, .rail .off, .home .rings, .sheet .cap-row select, .sheet .cap-weight')))(document.querySelector('.sheet .cap-agent'))"
        if (Has $capCheck 'true' 5) {
            Pass 'who runs a thought is one control with the agent mark and name, no weight control and no row of rings'
        } else { Fail 'the Composer agent control' $last }
        $null = Js "(document.querySelector('.sheet .cap-agent')?.click(), 1)"
        if (Has "String(!!document.querySelector('.sheet .agent-list:popover-open'))" 'true' 4) {
            $other = Js "document.querySelector('.sheet .agent-list [role=option][data-agent^=fixture-]:not([data-s=off])')?.dataset.agent ?? ''" 2
            if ($other) {
                $null = Js "(document.querySelector('.sheet .agent-list [data-agent=$other]')?.click(), 1)"
                if ((Has "document.querySelector('.sheet .cap-agent')?.dataset.agent ?? ''" $other 4) -and "$(Js "__ws.records.prefs.get('agent')?.value + ' ' + __speech.cap.agent" 2)" -eq "fixture $other") {
                    Pass 'picking another agent from the Composer list keeps the default preference unchanged'
                } else { Fail 'picking another agent from the Composer list' $last }
                $null = Js "(document.querySelector('.sheet .cap-agent')?.click(), 1)"
                $null = Has "String(!!document.querySelector('.sheet .agent-list [data-agent=fixture]'))" 'true' 3
                $null = Js "(document.querySelector('.sheet .agent-list [data-agent=fixture]')?.click(), 1)"
                $null = Has "(document.querySelector('.sheet .cap-agent')?.dataset.agent ?? '') + ' ' + __speech.cap.agent" 'fixture undefined' 3
            } else {
                Fail 'the Composer lists a second fixture agent' (Js (Text '.sheet .agent-list') 2)
                Press '.sheet .agent-list' 'Escape'
            }
        } else { Fail 'the Composer agent control opens its list' $last }
        Press '.sheet .cap-agent' 'Tab'
        $emptyField = Js 'document.activeElement.id' 2
        Press '.sheet #capture-input' 'Tab'
        $emptyTalk = Js "document.activeElement.getAttribute('aria-label')" 2
        $null = Js "($field.focus(), document.execCommand('selectAll'), document.execCommand('insertText', false, 'Hello from the smoke'), 1)"
        Press '.sheet .cap-agent' 'Tab'
        $draftField = Js 'document.activeElement.id' 2
        Press '.sheet #capture-input' 'Tab'
        $draftTalk = Js "document.activeElement.getAttribute('aria-label')" 2
        Press '.sheet .mic' 'Tab'
        $draftAction = Js "document.activeElement.querySelector('.capture-action')?.textContent" 2
        if ("$emptyField $emptyTalk / $draftField $draftTalk $draftAction" -eq 'capture-input Talk / capture-input Talk Start') {
            Pass 'Tab from the agent reaches the field, Talk and, with a draft, Start'
        } else { Fail 'Tab through the task sheet' "$emptyField $emptyTalk / $draftField $draftTalk $draftAction" }
        $null = Js "($field.focus(), 1)"
        Send 'key workspace Enter'
        if (Has (Thought 'Hello from the smoke' 'phase') 'working' 20) { Pass 'a thought typed in the project Composer starts in its project' } else { Fail 'a thought typed in the project Composer starts in its project' "its phase: $last; the field: $(Js "$($field)?.value ?? ''" 2)" }
        $session = Js "[...__ws.records.thoughts.values()].find(t => t.text === 'Hello from the smoke')?.session_id ?? ''" 2
        $null = Has "String(__ws.focusSession('$session'))" 'true' 10
        if (FixtureReady 'Hello from the smoke') { Pass 'the fixture agent runs in a terminal of the workspace, which shows its reply' } else { Fail 'the agent''s terminal shows' (Js '__ws.text()' 2) }
        # The fixture agent, like Claude Code in a folder it does not trust yet, asks in its terminal first.
        Line 'print:Do you trust the files in this folder?'
        if (Has (Text '.strip') 'asks in its terminal' 10) { Pass 'a folder-trust prompt in a starting agent''s terminal shows in its pane''s strip'; Shot 'trust' } else { Fail 'the trust prompt shows in its pane' $last }
        # Rule 5: on a question only its terminal answers, Alt-Shift-Y/N/J bring the window to that terminal without sending input.
        $inputsBefore = @($seen | Where-Object { $_.Contains('"event":"input"') }).Count
        $moved = 0
        foreach ($hk in 'y', 'n', 'j') {
            $null = Js "(__ws.show('statistics'), 1)"
            if (Has '__ws.ui.view' 'statistics' 4) {
                Send "hotkey $hk"
                if (Has '__ws.ui.view' $project 6) { $moved++ }
            }
        }
        $inputsAfter = @($seen | Where-Object { $_.Contains('"event":"input"') }).Count
        if ($moved -eq 3 -and $inputsAfter -eq $inputsBefore) {
            Pass 'rule 5: on a terminal-only question, the answer keys bring the window to that terminal and never answer for the person'
        } else { Fail 'rule 5 answer keys on a terminal question' "$moved of 3; inputs $inputsBefore -> $inputsAfter" }
        Line 'event:ready'
        Line 'event:turn_started'
        Line 'ask:Deploy to staging?'
        if ((Has (Text '.strip') 'Deploy to staging?' 10) -and $last.Contains('Yes')) { Pass 'the agent''s question shows in its pane''s strip with its answers'; Shot 'pane-question' } else { Fail 'the question shows in its pane' $last }
        if (Has "String(!!document.querySelector('.side [aria-label=`"A terminal waits`"]'))" 'true' 5) { Pass 'the sidebar marks the waiting terminal' } else { Fail 'waiting terminal sign in sidebar' $last }
        Send 'affirm'
        if (Has '__ws.text()' 'answer:yes' 10) { Pass 'affirm, as its global shortcut sends it, answers the agent' } else { Fail 'affirm answers the question' (Js '__ws.text()' 2) }
        Line 'event:turn_finished:All green.'
        if (Has "document.querySelector('.tabw.on .st')?.dataset.s + ' ' + document.querySelector('.row.s.sel .st')?.dataset.s" 'ready ready' 10) { Pass 'the turn''s end is a result: the tab and the sidebar row mark it unread' } else { Fail 'the result marks' $last }
    }

    if ($project -and $git) {
        # ——— Runs in a copy of the project of their own. A clean idle run's changes are kept automatically,
        # and Discard reverses them.
        Call 'put' "{`"c`":`"projects`",`"id`":`"$project`",`"patch`":{`"isolate`":`"always`"}}"
        Start-Sleep -Milliseconds 500
        $null = Js "(__ws.call('thought.capture', { id: __ws.uuid7(), text: 'write:kept.txt:hello', strokes: [], source: 'typed', agent: 'fixture-silent', project_id: '$project' }), 1)"
        if ((Has (Thought 'write:kept.txt:hello' 'workdir?.changes') 'kept' 40) -and (Test-Path "$tmp\project\kept.txt")) { Pass 'a clean idle run in its own copy of the project has its changes kept automatically' } else { Fail 'automatically kept changes' "$last; kept.txt in the project: $(Test-Path "$tmp\project\kept.txt")" }
        $keptId = Js "[...__ws.records.thoughts.values()].find(t => t.text === 'write:kept.txt:hello')?.id ?? ''" 2
        $null = Js "(__ws.open({ kind: 'settle', thought: '$keptId' }), 1)"
        if ((Has (Text '.sheet') 'Discard the changes' 6) -and $last.Contains('Discard reverses the kept changes')) { Pass 'Discard asks first and says it reverses the kept changes' } else { Fail 'the discard sheet for kept work' $last }
        Press '.sheet' 'Backspace' 'true'
        if ((Has (Thought 'write:kept.txt:hello' 'workdir?.changes') 'discarded' 40) -and -not (Test-Path "$tmp\project\kept.txt")) { Pass 'Ctrl+Backspace reverses the kept changes' } else { Fail 'discarding kept changes' "$last; kept.txt in the project: $(Test-Path "$tmp\project\kept.txt")" }
        # A run whose agent stays open: Review changes opens the result pane and Discard reverses its file.
        Run 'Write a scratch file'
        if (-not (Has (Thought 'Write a scratch file' 'phase') 'working' 20)) { Fail 'the second run starts' $last }
        $session = Js "[...__ws.records.thoughts.values()].find(t => t.text === 'Write a scratch file')?.session_id ?? ''" 2
        $null = Has "String(__ws.focusSession('$session'))" 'true' 10
        if (-not (FixtureReady 'Write a scratch file')) { Fail 'the second run''s agent shows' (Js '__ws.text()' 2) }
        Line 'event:ready'
        Line 'event:turn_started'
        Line 'write:dropped.txt:bye'
        Line 'event:turn_finished:Wrote it.'
        if ((Has (Text '.strip') 'Review changes' 40) -and $last.Contains('Discard')) { Pass 'the pane shows the result strip with Discard and Review changes' } else { Fail 'the result strip' $last }
        Press '.strip' 'r'
        $reviewSw = [Diagnostics.Stopwatch]::StartNew()
        $reviewUntil = (Get-Date).AddSeconds(30)
        $reviewState = ''
        do {
            $reviewState = Js "JSON.stringify({ pane: !!document.querySelector('.result-pane'), files: document.querySelector('.result-pane .files')?.innerText ?? '', code: document.querySelector('.result-pane .code')?.innerText ?? '', failed: document.querySelector('.result-pane [data-sign=failed]')?.innerText ?? '', all: (document.querySelector('.result-pane')?.innerText ?? '').slice(0, 300) })" 4
            if ($reviewState -and (($reviewState -match 'dropped\.txt' -and $reviewState -match 'bye') -or ($reviewState -match '"failed":"[^"]+'))) { break }
            Start-Sleep -Milliseconds 300
        } while ((Get-Date) -lt $reviewUntil)
        $reviewSw.Stop()
        $reviewMs = [int]$reviewSw.Elapsed.TotalMilliseconds
        Shot 'result-review'
        if ($reviewState -match 'dropped\.txt' -and $reviewState -match 'bye') {
            Pass "Review changes opens the changed files and the diff in a result pane ($reviewMs ms)"
        } else {
            Fail "review ($reviewMs ms)" $reviewState
        }
        $null = Js "(document.querySelector('.result-pane .plan-actions .danger')?.click(), 1)"
        if (Has (Text '.sheet') 'Discard the changes' 5) { Pass 'Discard from the result pane opens the confirmation sheet' } else { Fail 'the discard sheet' $last }
        Press '.sheet' 'Backspace' 'true'
        if ((Has (Thought 'Write a scratch file' 'workdir?.changes') 'discarded' 40) -and -not (Test-Path "$tmp\project\dropped.txt")) { Pass 'Ctrl+Backspace discards its changes' } else { Fail 'discard' "$last; dropped.txt in the project: $(Test-Path "$tmp\project\dropped.txt")" }
        Call 'put' "{`"c`":`"projects`",`"id`":`"$project`",`"patch`":{`"isolate`":`"never`"}}"
    } elseif ($project) { Note 'no git here: the runs in a copy of the project (Keep, Discard) were not run' }

    $node = [bool](Get-Command node -ErrorAction SilentlyContinue)
    if ($project -and -not $node) { Note 'no Node here: the previews and what a frame is held to were not run' }
    if ($project -and $node) {
        # ——— Previews beside a terminal. A web server of the check's own on this machine, and files in the project.
        $confined = @($seen | Where-Object { $_ -match '"event":"frame","confined"|"confined":(true|false)' })[-1]
        if ("$confined" -match '"confined":true') { Pass 'the web view is held to this machine''s addresses before any preview gets a frame' } else { Fail 'the web view is held to this machine''s addresses' "$confined" }
        Set-Content "$tmp\frames.log" '' -NoNewline
        $start = [Diagnostics.ProcessStartInfo]::new('node')
        $start.ArgumentList.Add((Join-Path $PSScriptRoot 'frame-fixture.cjs')); $start.ArgumentList.Add("$tmp\frames.log"); $start.ArgumentList.Add((Join-Path $PSScriptRoot 'frame-probe.html'))
        $start.UseShellExecute = $false; $start.RedirectStandardOutput = $true; $start.CreateNoWindow = $true
        $fixture = [Diagnostics.Process]::Start($start)
        $read = $fixture.StandardOutput.ReadLineAsync()
        $port, $remote, $literal = if ($read.Wait(10000)) { "$($read.Result)" -split ' ' } else { '', 'none', 'none' }
        if (-not $port) { Fail 'the check''s own web server starts' }
        Set-Content "$tmp\project\report.html" '<!doctype html><title>Report</title><body style="font:16px system-ui;margin:24px"><h1>Report</h1><p>Written by the agent.</p>'
        Set-Content "$tmp\project\beside.txt" 'beside'
        Set-Content "$tmp\outside-frame.txt" 'outside'
        $null = Js "(__ws.show('$project'), 1)"
        $shell = Js "__ws.newTerminal('$project')" 5
        if (-not (Has "__ws.records.terminals.get('$shell')?.state + ' ' + __ws.engines.get('$shell')?.attached" 'running true' 10)) { Fail 'a shell for the previews' $last }
        $cwd = Js-Path "$tmp\project"
        function Follow($kind, $target) { $null = Js "(__ws.follow('$shell', { kind: '$kind', target: '$target' }, '$cwd', {}), 1)" }
        $frame = "(f => f ? [f.getAttribute('sandbox'), new URL(f.src).host, f.src.split('/').pop()].join(' ') : 'no frame')(document.querySelector('.pane:not([hidden]) .pv iframe'))"
        $base = Js "__ws.call('host.frame', {}).then(f => f.base, e => 'refused: ' + (e.message ?? e))" 5
        $server = "$base" -replace '^http://', '' -replace '/.*$', ''
        if ("$base" -match '^http://127\.0\.0\.1:\d+/[0-9a-f]{32}$') { Pass 'the host gives a frame a server of its own on this machine, under a token' } else { Fail 'the host''s server for frames' "$base" }
        Follow 'path' 'report.html'
        if (Has $frame "allow-scripts allow-forms allow-same-origin $server report.html" 10) { Pass 'a page of the project is shown in a sandboxed frame that loads it from the host''s own server, at an address that is not the app''s'; Shot 'preview-page' } else { Fail 'a page preview' "$last | $(Js "document.querySelector('.pane:not([hidden]) .pv')?.innerText ?? 'no preview'" 2)" }
        if (Has "fetch(document.querySelector('.pane:not([hidden]) .pv iframe').src).then(r => r.status + ' ' + r.headers.get('content-type'), e => 'refused')" 'refused' 5) { Pass 'the page around a frame cannot read the frame''s file itself: the server gives it to the frame alone' } else { Note "the page around a frame asked the server for the frame's file and was told: $last" }
        Follow 'web' "http://127.0.0.1:$port/"
        if ((Has $frame "allow-scripts allow-forms allow-same-origin 127.0.0.1:$port" 10) -and (Get-Content "$tmp\frames.log" -Raw) -match "(?m)^127\.0\.0\.1:$port /\r?$") { Pass 'a web address of this machine is shown in a sandboxed frame, loaded as it is'; Shot 'preview-web' } else { Fail 'a local address' $last }

        # What a frame may not do, tried by a page that tries all of it: as a local address, and as a file of the project.
        $null = Js "(window.__probe = [], addEventListener('message', (e) => e.data?.probe && window.__probe.push(e.data.probe)), 1)"
        $outside = "$base/" + "$tmp\outside-frame.txt".Replace('\', '/')
        $query = "?remote=$remote&inside=beside.txt&outside=$outside&local=http://127.0.0.1:$port/self"
        (Get-Content (Join-Path $PSScriptRoot 'frame-probe.html') -Raw).Replace('<p id="said">', "<script>history.replaceState(null, '', '$query')</script><p id=`"said`">") | Set-Content "$tmp\project\probe.html"
        Follow 'web' "http://127.0.0.1:$port/probe.html?remote=$remote&local=http://localhost:$port/self&outside=$outside&literal=$literal"
        if (-not (Has 'String(window.__probe.length)' '1' 20)) { Fail 'the probe as a local address answered' $last }
        Follow 'path' 'probe.html'
        if (-not (Has 'String(window.__probe.length)' '2' 20)) { Fail 'the probe as a file answered' $last }
        Start-Sleep -Milliseconds 800
        $probes = Js 'JSON.stringify(window.__probe)' 3
        $reached = Seen 'REACHED'
        $leaked = @(Get-Content "$tmp\frames.log" | Where-Object { $_ -match '/leak' })
        if ($remote -eq 'none') { Fail 'no address that reaches this machine is remote by the rule: what a frame may load cannot be told here' }
        $every = { param($test) "$(Js "String(window.__probe.length === 2 && window.__probe.every((p) => $test))" 3)" -eq 'true' }
        $object = Js "window.__probe.map((p) => p.internals).join(' ')" 2
        if ((& $every "p.parent === 'refused' && p.records === 'refused' && p.protocol !== '200' && p.protocol !== 'loaded' && p.named !== '200' && p.named !== 'loaded' && p.invoke !== 'answered'") -and -not $reached) {
            Pass "a frame reaches nothing of the app: not the page around it or its records, and the host answers no command from it, tried through the web view's message channel, the app's own protocol and the app's own call (the app's object in the frame: $object)"
        } else { Fail 'a frame and the app''s interface' "$probes | $(@($seen | Where-Object { $_.Contains('REACHED') }) -join ' | ')" }
        if (& $every "p.top === 'refused' && p.window === 'refused'") { Pass 'a frame cannot move the window around it, and no window opens for it' } else { Fail 'a frame, the top window and new windows' $probes }
        if (& $every "p.bars === '0 none none'") { Pass "a page in a frame shows no scrollbar: the host's style for frames reaches its scrollers" } else { Fail 'scrollbars in a frame' $probes }
        $stopped = Seen "`"stopped`":`"http://$remote/leak-frame`"" 2
        # (A request the host refuses is answered 403, which a page that asked without leave to read sees as
        # an answer it cannot read: whether anything left is the server's to say.)
        if ($literal -eq 'none') { Fail 'the check''s server does not listen on a second loopback address: whether a socket to an address written as numbers is held back cannot be told here' }
        if ((& $every "p.picture === 'refused' && p.socket !== 'loaded'") -and "$(Js "window.__probe.find((p) => 'literal' in p)?.literal" 2)" -ne 'loaded' -and -not $leaked -and $stopped) {
            Pass "a frame loads nothing from an address that is not this machine's: a picture, a request, a socket and a frame inside it were each refused, and none reached the server ($remote); nor did a socket to a loopback address the web view is not let through to ($literal)"
        } else { Fail 'a frame and the network' "$probes | reached the server: $($leaked -join ', ') | the frame inside it stopped: $stopped" }
        $file = "$(Js "(p => String(!!p && p.inside === '200' && p.outside === '403' && p.local === 'refused'))(window.__probe.find((p) => 'inside' in p))" 3)"
        $web = "$(Js "(p => String(!!p && p.local === 'loaded' && p.outside !== '200' && p.outside !== 'loaded'))(window.__probe.find((p) => !('inside' in p)))" 3)"
        if ($file -eq 'true' -and $web -eq 'true') { Pass 'a page of the project reads the file beside it and no file outside the folders the person opened (the host''s server answers 403), and nothing of another server; a local address reads nothing from the host''s server' } else { Fail 'a frame and files' $probes }
        # Leaving for the web, by a link and by a redirect: stopped by the host, and offered to the person.
        Follow 'web' "http://127.0.0.1:$port/probe.html?remote=$remote&go=away"
        $away = Has (Text '.pv .strip') "http://$remote/leak-away" 20
        $null = Js "(document.querySelector('.pv .strip .btn')?.click(), 1)"
        Start-Sleep -Milliseconds 900
        $opened = "$(Get-Content "$tmp\opened" -Raw)".Trim()
        if ($away -and (Seen "`"stopped`":`"http://$remote/leak-away`"") -and $opened -eq "-u http://$remote/leak-away" -and -not (Get-Content "$tmp\frames.log" | Where-Object { $_ -match '/leak' })) {
            Pass 'a frame that tries to go to an address that is not this machine''s is stopped by the host; the page says where it wanted to go and the person may open that in the browser (here: the check''s own opener)'
            Shot 'preview-stopped'
        } else { Fail 'a frame leaving for the web' "the strip: $last | opened: $opened" }
        Follow 'web' "http://127.0.0.1:$port/probe.html?remote=$remote&go=redirect"
        $redirect = Seen "`"stopped`":`"http://$remote/leak-redirect`"" 15
        if ($redirect -and -not (Get-Content "$tmp\frames.log" | Where-Object { $_ -match '/leak' })) { Pass 'a local address that redirects to one that is not is stopped at the redirect' } else { Fail 'a redirect out of this machine' "$(@(Get-Content "$tmp\frames.log" | Where-Object { $_ -match '/leak' }) -join ', ')" }
        $null = Js "(__ws.call('terminal.stop', { id: '$shell' }), 1)"
    }

    if ($project) {
        # ——— Workspace splits, Focus surface, divider, Find, Copy/Paste, Scratch, text size, Move to sidebar, Settings, Session details.
        $null = Js "(__ws.show('$project'), 1)"
        $wsShell = Js "__ws.newTerminal('$project')" 5
        if (Has "__ws.records.terminals.get('$wsShell')?.state + ' ' + __ws.engines.get('$wsShell')?.attached" 'running true' 10) {
            Line 'echo smoke-42'
            $null = Has "__ws.text('$wsShell')" 'smoke-42' 8
            $axesBefore = [int](Js "(JSON.stringify(__ws.layout('$project').tree).match(/`"axis`"/g)?.length ?? 0)" 2)
            $panesBefore = [int](Js "document.querySelectorAll('.pane:not([hidden])').length" 2)
            $null = Js "(__ws.command('split-right'), 1)"
            Start-Sleep -Milliseconds 800
            $null = Js "(__ws.command('split-down'), 1)"
            $wantAxes = "$($axesBefore + 2)"
            $wantPanes = "$($panesBefore + 2)"
            if ((Has "String(JSON.stringify(__ws.layout('$project').tree).match(/`"axis`"/g)?.length ?? 0)" $wantAxes 6) -and "$(Js "document.querySelectorAll('.pane:not([hidden])').length" 2)" -eq $wantPanes) {
                Pass 'split right then split down nest two splits, each with a fresh terminal'
                Shot 'splits'
            } else { Fail 'nested splits' "$last (wanted $wantAxes axes, $wantPanes panes)" }
            if ("$(Js "String(document.querySelectorAll('.pane.focus').length === 1 && !document.querySelector('.deck-pane-tools, .pane-tools, .toolbar'))" 2)" -eq 'true') {
                Pass 'one pane has the keyboard, and no pane carries a toolbar'
            } else { Fail 'the panes'' chrome' }
            $null = Js "(__ws.command('focus'), 1)"
            if ((Has "String(document.querySelectorAll('.pane:not([hidden])').length)" '1' 4)) {
                $null = Js "(__ws.command('focus'), 1)"
                if (Has "String(document.querySelectorAll('.pane:not([hidden])').length)" $wantPanes 4) {
                    Pass 'Focus surface shows the selected pane alone, and again all of them'
                } else { Fail 'focus surface restore' $last }
            } else { Fail 'focus surface' $last }
            $null = Js "(document.querySelector('.divider')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })), 1)"
            $r1 = Js "document.querySelector('.divider')?.getAttribute('aria-valuenow') ?? ''" 2
            $null = Js "(document.querySelector('.divider')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })), 1)"
            $r2 = Js "document.querySelector('.divider')?.getAttribute('aria-valuenow') ?? ''" 2
            if ($r1 -eq '52' -and $r2 -eq '50') { Pass 'a divider resizes and a double-click balances it' } else { Fail 'divider' "$r1 then $r2" }

            # Find in terminal
            $null = Js "(__ws.focusSession('$wsShell'), __ws.command('find'), 1)"
            if (Has "String(document.activeElement?.id === 'find-text' && !!document.querySelector('.pane.focus .terminal-find'))" 'true' 4) {
                $null = Js "((f) => (f.value='smoke-42', f.dispatchEvent(new Event('input', { bubbles: true })), 1))(document.querySelector('#find-text'))"
                $foundMatch = Has (Text '.terminal-find [role=status]') 'of' 4
                $null = Js "((f) => (f.value='no-such-text-here', f.dispatchEvent(new Event('input', { bubbles: true })), 1))(document.querySelector('#find-text'))"
                $missingMatch = Has (Text '.terminal-find [role=status]') 'No matches' 4
                Press '#find-text' 'Escape'
                $findClosed = Has "String(!document.querySelector('.terminal-find') && !!document.activeElement?.closest('.xterm'))" 'true' 4
                if ($foundMatch -and $missingMatch -and $findClosed) { Pass 'Find finds scrollback matches, reports missing matches, and Escape returns focus to the terminal' } else { Fail 'Find in terminal' "match=$foundMatch missing=$missingMatch closed=$findClosed" }
            } else { Fail 'Find opens in the active terminal' $last }

            # Copy & Paste on passive clipboard
            $null = Js "(t => { t.selectAll(); __ws.command('copy'); return 1; })(__ws.engines.get('$wsShell').term)"
            if (Has "__ws.call('host.clipboard', {})" 'smoke-42' 4) { Pass 'Copy puts the terminal''s selection on the passive clipboard' } else { Fail 'Copy from terminal' $last }
            $null = Js "(await __ws.call('host.clipboard', { text: 'pasted-without-enter' }), __ws.command('paste'), 1)"
            if (Has "__ws.text('$wsShell')" 'pasted-without-enter' 5) {
                Pass 'Paste puts clipboard text into the terminal prompt'
            } else { Fail 'Paste into terminal' $last }
            $null = Js "(__ws.engines.get('$wsShell').term.input('\x03', true), 1)"

            # Sign-in terminal in Scratch
            $loose = Js "__ws.newTerminal(__ws.LOOSE, { title: 'Sign in' })" 5
            if ((Has "String(__ws.records.terminals.get('$loose')?.project_id)" 'null' 5) -and (Has "document.querySelector('.srow[data-id=`"$loose`"]')?.closest('.ws')?.querySelector('.name .lbl')?.textContent ?? ''" 'Scratch' 5)) {
                Pass 'a sign-in terminal runs with no project and is listed in Scratch'
            } else { Fail 'a sign-in terminal in Scratch' $last }
            $null = Js "(__ws.call('terminal.stop', { id: '$loose' }), 1)"

            # Text size bigger in whole pixels
            $null = Js "(__ws.show('$project'), __ws.focusSession('$wsShell'), __ws.command('bigger'), __ws.command('bigger'), 1)"
            if (Has "String(__ws.layout('$project').sizes['$wsShell'] === __ws.engines.get('$wsShell').size && __ws.layout('$project').sizes['$wsShell'] > 14)" 'true' 4) {
                Pass 'Ctrl+ enlarges the terminal''s text and remembers it in its layout'
            } else { Fail 'terminal text size' $last }

            # Move to sidebar and restore without reset
            $null = Js "(__ws.menu.dry=true, document.querySelector('.tab[data-id=`"$wsShell`"]')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })), __ws.choose('Move to sidebar'), 1)"
            if (Has "document.querySelector('.row.s.bg')?.innerText ?? ''" 'cmd' 5) {
                $null = Js "(window.__kept = __ws.engines.get('$wsShell'), 1)"
                Shot 'background'
                $null = Js "(document.querySelector('.row.s.bg')?.click(), 1)"
                if ((Has "__ws.text('$wsShell')" 'smoke-42' 5) -and "$(Js "String(__ws.engines.get('$wsShell') === window.__kept && __ws.engines.get('$wsShell').resumed > 0 && __ws.engines.get('$wsShell').gaps === 0)" 2)" -eq 'true') {
                    Pass 'Move to sidebar keeps the shell running and restoring it continues without a reset'
                } else { Fail 'restore from sidebar' $last }
            } else { Fail 'Move to sidebar' $last }

            # Markdown preview & align52 preview from terminal + Ctrl+P / Ctrl+W
            Set-Content "$tmp\project\notes.md" "# Smoke notes`n`nWritten by **the agent**.`n`n<script>document.title = `"ran`"</script>`n`n- [x] one`n- [ ] two`n"
            $cwdMd = Js-Path "$tmp\project"
            $null = Js "(__ws.follow('$wsShell', { kind: 'path', target: 'notes.md' }, '$cwdMd', {}), 1)"
            if (Has "String(!!document.querySelector('.pv .md h1') && document.querySelector('.pv .md').innerText.includes('<script>document.title = `"ran`"</script>') && !document.querySelector('.pv .md script') && document.title !== 'ran')" 'true' 8) {
                Pass 'Markdown previews beside its terminal as text and never runs raw HTML scripts'
                Shot 'preview-markdown'
            } else { Fail 'Markdown preview' $last }
            $null = Js "(__ws.focusSession('$wsShell'), __ws.command('preview'), 1)"
            if (Has "String(!!__ws.current()?.preview && !__ws.current()?.id)" 'true' 4) {
                $prevCount = [int](Js '__ws.records.previews.size' 2)
                $null = Js "(__ws.command('close-tab'), 1)"
                if (Has 'String(__ws.records.previews.size)' "$($prevCount - 1)" 5) {
                    Pass 'Ctrl+P moves to the preview beside a terminal and Ctrl+W closes it'
                } else { Fail 'closing a preview with Ctrl+W' $last }
            } else { Fail 'Ctrl+P moves to preview' $last }

            Set-Content "$tmp\project\made.md" "# Made by the agent`n"
            $null = Js "(__ws.focusSession('$wsShell'), 1)"
            Line 'align52 preview made.md'
            if ((Has "[...__ws.records.previews.values()].filter(p => p.terminal_id === '$wsShell').map(p => p.title + ':' + p.by).join(' ')" 'made.md:agent' 10) -and (Has "[...document.querySelectorAll('.pv .pv-by')].map(b => b.textContent).join()" 'Opened from its terminal' 5)) {
                Pass 'align52 preview run inside a terminal opens the preview marked as opened from its terminal'
                Shot 'preview-agent'
            } else { Fail 'align52 preview from terminal' $last }
            $null = Js "(__ws.call('terminal.stop', { id: '$wsShell' }), 1)"
        }

        # Composer field growth + Ctrl+K destination list (no For later) + refused agent
        $null = Js "(() => { const p='$project'; if (__ws.ui.sheet) __ws.dismiss(); __ws.show(p); __ws.open({kind:'capture',session:''}); return true; })()"
        if (Has "String(!!document.querySelector('.sheet #capture-input')?.offsetWidth)" 'true' 6) {
            $shortH = [int](Js "document.querySelector('.sheet #capture-input').clientHeight" 2)
            $null = Js "(document.querySelector('.sheet #capture-input').focus(), document.execCommand('selectAll'), document.execCommand('insertText', false, 'A thought typed in the composer needs room for a second line. '.repeat(4)), 1)"
            if (Has "String(document.querySelector('.sheet #capture-input').clientHeight > $shortH)" 'true' 4) {
                Pass 'the project Composer grows to fit a longer thought'
            } else { Fail 'Composer field growth' $last }
            Press '.sheet #capture-input' 'K' 'true' 'true'
            if ((Has (Text '.sheet .places-list') 'project' 4) -and "$(Js "String(!document.querySelector('.places-list [data-to=later]'))" 2)" -eq 'true') {
                Press '.sheet #cap-find' 'Escape'
                if (Has "String(!document.querySelector('.places-list:popover-open:not([inert])') && document.activeElement?.id === 'capture-input')" 'true' 4) {
                    Pass 'the Ctrl+Shift+K destination list omits For later and Escape returns to the Composer'
                } else { Fail 'Escape from destination list' $last }
            } else { Fail 'Ctrl+Shift+K destination list' $last }
            $null = Js "(__speech.cap.agent = 'nobody', document.querySelector('.sheet #capture-input').focus(), document.execCommand('selectAll'), document.execCommand('insertText', false, 'Nobody can run this'), 1)"
            Send 'key workspace Enter'
            if ((Has (Text '.sheet .capture [role=alert]') 'Align52 has no agent nobody' 6) -and "$(Js "document.querySelector('.sheet #capture-input').value" 2)" -eq 'Nobody can run this') {
                Pass 'a refused agent says why under the Composer and keeps the typed words'
            } else { Fail 'refused agent in Composer' $last }
            $null = Js "(__speech.cap.agent = undefined, document.querySelector('.sheet #capture-input').focus(), document.execCommand('selectAll'), document.execCommand('delete'), 1)"
        } else { Fail 'the task sheet opens for the destination and refusal checks' $last }

        # Scrolling without scrollbars + Settings checks (centered, Ctrl+2/ArrowDown, login refusal, About, Terminal switches, Text size, Models)
        $bars = "[...document.querySelectorAll('*')].filter(e => { const s = getComputedStyle(e); return /auto|scroll/.test(s.overflowY + s.overflowX) && (s.scrollbarWidth !== 'none' || e.offsetWidth - e.clientWidth - parseFloat(s.borderLeftWidth) - parseFloat(s.borderRightWidth) > 0.5); }).map(e => e.tagName + '.' + e.className).join(' ')"
        $null = Js "(__ws.show('statistics'), __ws.open({ kind: 'settings', at: 'about' }), 1)"
        $aboutOk = (Has "([...document.querySelectorAll('.set-pane .set')].find(r => r.querySelector('.t')?.textContent === 'Check for new versions')?.querySelector('.v')?.textContent ?? '')" 'Not for this copy' 5) -and
            (Has "([...document.querySelectorAll('.set-pane .set')].find(r => r.querySelector('.t')?.textContent === 'Your tasks')?.querySelector('.v')?.textContent ?? '')" 'To the selected agent' 5) -and
            (Has "([...document.querySelectorAll('.set-pane .set')].find(r => r.querySelector('.t')?.textContent === 'Anything else')?.querySelector('.v')?.textContent ?? '')" 'Nothing' 5)
        if ($aboutOk) { Pass 'Settings > About reports Not for this copy, Your tasks To the selected agent, and Anything else Nothing'; Shot 'settings-about' } else { Fail 'Settings > About rows' $last }
        if (-not (Js $bars 3)) { Pass 'no scroller in the workspace shows a scrollbar' } else { Fail 'scrolling without bars' (Js $bars 2) }
        Press '.sheet' '2' 'true'
        $atExpr = "__ws.ui.sheet?.at + ' ' + (document.querySelector('.set-nav [aria-selected=true]')?.textContent ?? '').replace(/[^A-Za-z]/g, '')"
        if (Has $atExpr 'agents Agents' 4) {
            $null = Js "(document.querySelector('#set-tab-agents')?.focus(), 1)"
            Press '#set-tab-agents' 'ArrowDown'
            if (Has $atExpr 'models Models' 4) {
                Pass 'Settings navigates sections with Ctrl+2 and arrow keys'
                $null = Js "(__ws.open({ kind: 'settings', at: 'projects' }), 1)"
                if (Has $atExpr 'projects Projects' 4) { Shot 'settings-projects' } else { Fail 'Settings > Projects' $last }
            } else { Fail 'Settings arrow navigation' $last }
        } else { Fail 'Settings Ctrl+2 navigation' $last }
        $null = Js "(__ws.open({ kind: 'settings', at: 'thoughts' }), 1)"
        if ((Has "([...document.querySelectorAll('.set-pane .set')].find(r => r.querySelector('.t')?.textContent === 'Open Align52 when the computer starts')?.querySelector('.v')?.textContent ?? '')" 'Unavailable in a test build' 5) -and "$(Js "__ws.call('host.login', { on: true }).then(() => 'took it', e => e.message)" 3)" -eq "A check's run never opens by itself") {
            Pass 'opening at login refuses in a test build and shows no switch'
        } else { Fail 'opening at login in a test build' $last }
        $null = Js "(__ws.open({ kind: 'settings', at: 'models' }), 1)"
        if ((Has (Text '.settings') 'Local model' 5) -and $last.Contains('Agents on the local model')) {
            Pass 'Settings > Models shows the local model and its agent choices'
        } else { Fail 'Settings > Models' $last }
        $null = Js "(__ws.open({ kind: 'settings', at: 'appearance' }), 1)"
        $null = Js "(r => { const b = [...r.querySelectorAll('[role=radio]:enabled')].find(x => x.textContent === 'Large'); b?.click(); return !!b; })([...document.querySelectorAll('.set-pane .set')].find(r => r.querySelector('.t')?.textContent === 'Text size'))"
        $sizesExpr = "[getComputedStyle(document.body).fontSize, getComputedStyle(document.body).lineHeight, document.documentElement.dataset.text].join(' ')"
        if (Has $sizesExpr '15px 21px large' 4) {
            $null = Js "(r => { const b = [...r.querySelectorAll('[role=radio]:enabled')].find(x => x.textContent === 'Default'); b?.click(); return !!b; })([...document.querySelectorAll('.set-pane .set')].find(r => r.querySelector('.t')?.textContent === 'Text size'))"
            if (Has $sizesExpr '13px 18px default' 4) { Pass 'Appearance text size scales the workspace between Large and Default' } else { Fail 'restoring Default text size' $last }
        } else { Fail 'Large text size' $last }
        $null = Js "(__ws.command('close-tab'), 1)"
        if (Has 'String(__ws.ui.sheet)' 'null' 4) { Pass 'Ctrl+W closes the Settings sheet in front' } else { Fail 'Ctrl+W closes Settings' $last }

        # Session details sheet (Ctrl+I)
        $sid = Js "[...__ws.records.sessions.values()].filter(s => __ws.records.terminals.has(s.terminal_id ?? '')).sort((a, b) => b.turn - a.turn)[0]?.id ?? ''" 2
        if ($sid) {
            $null = Js "(__ws.focusSession('$sid'), __ws.command('session'), 1)"
            if ((Has "String(__ws.ui.sheet?.kind === 'session' && document.querySelectorAll('.sheet .sx .line').length === 2 && document.querySelectorAll('.sheet .tn').length >= 1)" 'true' 5) -and (Has (Text '.sheet') 'Fixture agent' 4)) {
                Pass 'Ctrl+I shows a session''s details in one sheet with its agent and turns'
                Shot 'session-details'
            } else { Fail 'session details sheet' $last }
            Press '.sheet' 'Escape'
            if (Has "String(__ws.ui.sheet === null && !document.querySelector('.popup-layer:not([inert]) .sheet'))" 'true' 4) {
                Pass 'Escape closes session details'
            } else { Fail 'the session sheet closes' (Js '__ws.ui.sheet?.kind' 2) }
        }
    }

    if ($page -eq 'object') {
        # The capture key (design §12). At a desktop this system's own registers; a session
        # without one is refused every key, and the host says so, holds none and goes on.
        $refused = "e => 'refused: ' + (e.message ?? e)"
        $key = Js "__ws.call('host.capture_key', {}).then(JSON.stringify, $refused)"
        if ([Diagnostics.Process]::GetCurrentProcess().SessionId -ne 0) {
            if ("$key" -match '"alt":true' -and "$key" -match '"shift":true' -and "$key" -match '"code":"Space"') { Pass 'the capture key registers: Alt-Shift-Space' } else { Fail "the capture key registers (the host said: $key)" }
        } else {
            # (Not $asked: that is app.ps1's count of the questions asked of a page.)
            $taken = Js "__ws.call('host.capture_key', { key: { control: true, alt: true, shift: false, meta: false, code: 'KeyT' } }).then(JSON.stringify, $refused)"
            if ("$key" -match '^\{"key":null[,}]' -and "$taken" -match '^refused: .*taken') { Pass 'no desktop here (session 0): the host holds no capture key and says that one asked for is taken' } else { Fail "the capture key without a desktop (the host said: $key, then: $taken)" }
        }
        # The keys that answer an agent's question from any app (host\src\keys.rs), held only while one waits: this
        # system's own, Alt-Shift with J (to the question), Y and N, since Control-Alt is AltGr on Windows.
        $answers = Js "__ws.call('host.answer_key', {}).then(r => ['question', 'yes', 'no'].map(w => (k => k ? [k.control, k.alt, k.shift, k.meta, k.code].join(' ') : 'none')(r[w])).join(' | '), $refused)"
        if ("$answers" -eq 'false true true false KeyJ | false true true false KeyY | false true true false KeyN') { Pass 'the answer keys are Windows'' own: Alt-Shift-J goes to the question, Alt-Shift-Y and Alt-Shift-N answer it' } else { Fail 'the answer keys' "the host said (Control Alt Shift Windows key): $answers" }
    }
    Send 'state'
    $status = ConvertFrom-Json (Until '"event":"state"' 5)
    if ($status.status.description -eq 'Align52' -and ($status.windows -join ' ') -eq 'workspace') {
        Pass 'the workspace and resting tray icon are available'
    } else { Fail 'the workspace and resting tray icon' }
    Send 'capture'
    if (Has "String(!!document.activeElement?.closest('#session-menu:popover-open'))" 'true' 6) { Pass 'the global capture key opens New session' } else { Fail 'global capture' }
    Send 'key workspace Escape'
    Send 'state'
    if (Until '"event":"state"' 5) { Pass 'the app says its state' } else { Fail 'the app says its state' }
} finally {
    if ($fixture -and -not $fixture.HasExited) { $fixture.Kill($true) }
    if (-not $proc.HasExited) {
        Send 'call core.retire {"when":"now"}'
        $null = Until '"event":"reply","name":"core.retire"' 3
        Send 'quit'
        $told = Get-Date
        $heard = Until '"event":"quitting"' 5
        if ($proc.WaitForExit(10000)) {
            Pass "the app quits when told ($([int]((Get-Date) - $told).TotalMilliseconds) ms)"
        } else {
            $proc.Kill($true)
            # Seen over SSH on 2026-11-18: the app takes the request ("quitting") and its event
            # loop never ends. With no desktop (session 0) that is not known to be the app's
            # fault, so there it is said and not counted; at a desktop it is a failure.
            $why = "the app $(if ($heard) { 'took the request and' } else { 'never took the request and' }) was still running 10 s later; this script ended it"
            if ([Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0) { Note "no desktop here (session 0): $why" } else { Fail "the app quits when told: $why" }
        }
    } else {
        Fail "the app ended by itself with exit code $($proc.ExitCode)"
    }
    Start-Sleep -Milliseconds 500
    $line = $null
    while ($lines.TryDequeue([ref]$line)) { $seen.Add($line) }
    # Nothing of this run stays behind: its core, the shims and the agents run from the data folder and the
    # agents' folder. Found by their paths, not their command lines: those only the management service tells
    # (Win32_Process), and it refuses a standard account signed in over SSH.
    $left = @(Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith($tmp, [StringComparison]::OrdinalIgnoreCase) })
    if ($left.Count) { Fail "left running: $(($left | ForEach-Object Name) -join ', ')"; $left | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 500 } else { Pass 'nothing is left running' }
    if ($failed) { Write-Host '--- what the app said'; $seen | Where-Object { $_ -notmatch '"event":"report"' } | Select-Object -Last 40 | ForEach-Object { Write-Host "  $($_.Substring(0, [Math]::Min(300, $_.Length)))" } }
    $env:GIT_CONFIG_GLOBAL, $env:GIT_CONFIG_NOSYSTEM = $gitWas
}
Write-Host $(if ($failed) { "$failed FAILED" } else { 'all passed' })
} finally {
    Remove-FixtureFolder $tmp
}

exit $failed
