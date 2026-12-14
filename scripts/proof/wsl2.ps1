[CmdletBinding()]
param([string]$Distribution, [string]$App, [switch]$Preflight, [switch]$SelfTest)
$ErrorActionPreference = 'Stop'
$caseNames = @('Discovery','WSL 1 refusal','First and second rollout','Shell input, resize, colour and 1 MiB',
    'Agent login and start commands','Prompt waits for folder trust','Private session terminal','Dev server preview','File preview','Shared board offline replay',
    'Distribution termination','WSL shutdown','Docker sandbox','Sandbox preview','Spaces and non-ASCII paths','Secondary drive home')
$results = [ordered]@{}
$burstCount = '(window.proofBytes.match(/^x{127}\r?$/gm)||[]).length'
function AnnouncedPort($text) { "Number(($text).match(/proof-port (\d+)/)?.[1] || 0)" }
function Rows($lines) {
    foreach ($line in $lines) {
        $clean = ([string]$line).Replace([string][char]0,'').TrimStart([char]0xfeff).Trim()
        if ($clean -match '^\*?\s*(.+?)\s+\S+\s+([12])$') {
            [pscustomobject]@{ Name=$Matches[1].Trim(); Version=[int]$Matches[2] }
        }
    }
}
function Read-Listing([byte[]]$bytes) {
    # wsl.exe normally emits UTF-16LE even when the PowerShell console uses UTF-8.
    $encoding = if ($bytes -contains 0 -or ($bytes.Length -ge 2 -and $bytes[0] -eq 255 -and $bytes[1] -eq 254)) {
        [Text.Encoding]::Unicode
    } else { [Text.Encoding]::UTF8 }
    Rows ($encoding.GetString($bytes) -split '\r?\n')
}
function Distributions {
    $start = [Diagnostics.ProcessStartInfo]::new('wsl.exe','--list --verbose')
    $start.UseShellExecute=$false; $start.RedirectStandardOutput=$true; $start.RedirectStandardError=$true
    $proc=[Diagnostics.Process]::Start($start); $bytes=[IO.MemoryStream]::new()
    try {
        $read=$proc.StandardOutput.BaseStream.CopyToAsync($bytes); $errorText=$proc.StandardError.ReadToEndAsync()
        if (!$proc.WaitForExit(15000)) { $proc.Kill(); $proc.WaitForExit(); return }
        $read.GetAwaiter().GetResult() | Out-Null; $null=$errorText.GetAwaiter().GetResult()
        if (!$proc.ExitCode) { Read-Listing $bytes.ToArray() }
    } finally { $bytes.Dispose(); $proc.Dispose() }
}
# wsl.exe relays the distribution's UTF-8. The console's own code page must not decode a path.
function FromLinux([scriptblock]$Call) {
    $console = [Console]::OutputEncoding
    try { [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); & $Call } finally { [Console]::OutputEncoding = $console }
}
function Result($name,$state,$detail) {
    $results[$name] = "$state`: $detail"
    Write-Host "$name | $($results[$name])"
}
function Case($name,[scriptblock]$body) {
    try { $message = & $body; Result $name 'pass' ($message -join ' ') }
    catch {
        # Only messages written by this harness are public. Native tools and
        # transport exceptions may contain a private path or credential.
        $message = $_.Exception.Message
        if ($message.StartsWith('skip|')) { Result $name 'cannot run' $message.Substring(5) }
        elseif ($message.StartsWith('proof|')) { Result $name 'fail' $message.Substring(6) }
        else { Result $name 'fail' ("unexpected error in case, script line " + $_.InvocationInfo.ScriptLineNumber) }
    }
}
function Need($condition,$reason) { if (!$condition) { throw "proof|$reason" } }
function Skip($reason) { throw "skip|$reason" }
function MissingWSL { foreach ($n in $caseNames) { Result $n 'cannot run' 'WSL 2 is not available' } }
if ($SelfTest) {
    $r = @(Rows @(' NAME STATE VERSION',"* Dev Space   Running    2",('L' + [char]0 + 'egacy Stopped 1')))
    Need ($r.Count -eq 2 -and $r[0].Name -eq 'Dev Space' -and $r[1].Version -eq 1) 'distribution list parser'
    $sample = "* Dev $([char]0xfc)   Running    2"
    foreach ($encoding in [Text.Encoding]::Unicode,[Text.Encoding]::UTF8) {
        $row = Read-Listing $encoding.GetBytes($sample)
        Need ($row.Name -ceq "Dev $([char]0xfc)" -and $row.Version -eq 2) 'Unicode distribution discovery'
    }
    $page = [Console]::OutputEncoding.CodePage
    Need ((FromLinux { [Console]::OutputEncoding.CodePage }) -eq 65001 -and [Console]::OutputEncoding.CodePage -eq $page) 'UTF-8 for Linux output only'
    Case 'positive' { 'observed' }; Case 'negative' { Need $false 'evidence' }; Case 'missing' { Skip 'reason' }
    Need ($results.positive -eq 'pass: observed' -and $results.negative -eq 'fail: evidence' -and $results.missing -eq 'cannot run: reason') 'result classifications'
    $results.Clear(); MissingWSL
    Need ($results.Count -eq $caseNames.Count -and @($results.Values | Where-Object { $_ -ne 'cannot run: WSL 2 is not available' }).Count -eq 0) 'complete unavailable matrix'
    if (Get-Command node -ErrorAction SilentlyContinue) {
        $port = AnnouncedPort "'ready proof-port 3128'"
        & node -e "global.window={proofBytes:'x'.repeat(127)+'\r\n'+'x'.repeat(127)+'\n'};process.exit(($burstCount)===2 && $port===3128 ? 0 : 1)"
        Need ($LASTEXITCODE -eq 0) 'terminal byte and port evidence expressions'
    }
    Write-Host 'PASS proof kit self-tests'; return
}
$missing = @()
foreach ($item in @('git','gh','rustup','rustc','cargo','node','npm')) {
    if (!(Get-Command $item -ErrorAction SilentlyContinue)) { $missing += $item }
}
if ($missing -notcontains 'gh') { & gh auth status *> $null; if ($LASTEXITCODE) { $missing += 'GitHub CLI sign-in' } }
if ($missing -notcontains 'git') {
    if ((& git --version) -notmatch 'git version (\d+\.\d+\.\d+)' -or [version]$Matches[1] -lt [version]'2.41.0') { $missing += 'Git 2.41 or newer' }
}
if ($PSVersionTable.PSVersion.Major -lt 7) { $missing += 'PowerShell 7' }
if ($missing -notcontains 'node') { if ((& node -v) -notmatch '^v22\.') { $missing += 'Node 22' } }
if ($missing -notcontains 'rustup') {
    if ((& rustup show active-toolchain 2>$null) -notmatch '^stable-x86_64-pc-windows-msvc') { $missing += 'stable x64 MSVC Rust toolchain' }
    $installed = @(& rustup component list --installed 2>$null)
    foreach ($component in 'rustfmt','clippy') {
        if (!($installed -match "^$component-x86_64-pc-windows-msvc$")) { $missing += $component }
    }
}
if ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64' -or ![Environment]::Is64BitOperatingSystem -or [Environment]::OSVersion.Version.Build -lt 22000) { $missing += 'Windows 11 x64' }
$distros = @()
if (Get-Command wsl.exe -ErrorAction SilentlyContinue) {
    $distros = @(Distributions)
}
$v2 = @($distros | Where-Object Version -eq 2)
if (!$v2.Count) { $missing += 'WSL 2 distribution' }
$guestSource = (Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'wsl2-guest.sh')).Replace("`r",'')
function LinuxPath($windows) { (FromLinux { & wsl.exe --distribution $Distribution --exec wslpath -a -u "$windows" }).Trim() }
function Guest([string[]]$Arguments,[string]$LinuxHome) {
    # A home is given the way the app gives it: named to env inside the distribution.
    [string[]]$launch = if ($LinuxHome) { 'env',"HOME=$LinuxHome",'sh' } else { 'sh' }
    $output = FromLinux { $guestSource | & wsl.exe --distribution $Distribution --exec @launch -s -- @Arguments 2>$null }
    if ($LASTEXITCODE -ne 0) { throw "proof|Linux fixture step $($Arguments[0]) exited $LASTEXITCODE" }
    $output
}
if ($v2.Count) {
    if (!$Distribution -or !($v2.Name -ccontains $Distribution)) { $missing += 'exact name of the selected WSL 2 distribution' }
    else {
        try { $provider = @(Guest @('prereq')); Need ($provider.Count -eq 2) 'provider missing' }
        catch { $missing += 'Git and a runnable Claude Code or Codex CLI inside the selected distribution' }
    }
}
if ($missing.Count) { Write-Host ('Missing prerequisites: ' + ($missing -join ', ')) }
else { Write-Host 'All prerequisites present' }
if (!$v2.Count) { MissingWSL; return }
if ($Preflight) { if ($missing.Count) { exit 2 }; return }
if ($missing.Count) { foreach ($n in $caseNames) { Result $n 'cannot run' ($missing -join ', ') }; exit 2 }
if (!$App) {
    $entry = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Align52' -ErrorAction SilentlyContinue
    if ($entry.InstallLocation) { $App = Join-Path $entry.InstallLocation.Trim('"') 'align52-app.exe' }
}
if (!$App -or !(Test-Path -LiteralPath $App -PathType Leaf)) { throw 'Install the verified current-user preview before running live cases.' }
if (Get-Process -Name 'align52-app' -ErrorAction SilentlyContinue) { throw 'Close Align52 before this isolated run.' }
. (Join-Path $PSScriptRoot '../../host/scripts/app.ps1')
# A changed environment address clears its start commands. Set the proof command
# after the final rollout. Codex and Antigravity ask about trust once per folder.
# The separate sandbox disk proof checks free space every second. Review names
# untracked files removed from the copy, largest first, after a low-space stop.
function ProjectId {
    $time = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds().ToString('x12')
    $random = [guid]::NewGuid().ToString('D')
    "$($time.Substring(0,8))-$($time.Substring(8))-7$($random.Substring(15))"
}
function Json($value) { ConvertTo-Json -InputObject $value -Depth 10 -Compress }
function Value($expression,$seconds=20) {
    $value = Js $expression $seconds
    if ($null -eq $value -or ($value -is [string] -and $value.StartsWith('error:'))) { throw 'proof|workspace call failed or did not return before its deadline' }
    $value
}
function Wait-Page($expression,$reason,$seconds=30) {
    $end = (Get-Date).AddSeconds($seconds)
    do {
        $value = Js "Boolean($expression)" 2
        if ($value -is [bool] -and $value) { return }
        Start-Sleep -Milliseconds 150
    } while ((Get-Date) -lt $end)
    throw "proof|$reason"
}
function Rpc($name,$arguments) { Value "__ws.call($(Json $name),$(Json $arguments))" }
function Connect($target) {
    # Switching the primary target reloads the document and can retire its waiter.
    # A reloaded page returns to the environment it last showed. The page's own switch
    # to this computer forgets that environment first, and so does this one.
    $forget = if ($target -eq $localTarget) { "localStorage.removeItem('align52.windowTarget.workspace')," } else { '' }
    $null = Value "($forget void __ws.call('host.environment_connect',{target:$(Json $target)}),true)"
    Wait-Page "window.__ws?.ui.ready && __ws.records.activeTarget === $(Json $target) && !__ws.envStore.isTargetOffline($(Json $target)) && !__ws.envStore.isTargetReconnecting($(Json $target))" 'target did not become the active workspace' 60
}
function Open-Shell {
    $id = Value "(__ws.show($(Json $remoteProject)), __ws.newTerminal($(Json $remoteProject)))"
    Wait-Page "__ws.current()?.id === $(Json $id) && __ws.engines.get($(Json $id))?.attached" 'shell terminal did not attach'
    $id
}
function Type-Line($command) { Need (Value "__ws.type($(Json $command))") 'terminal rejected input' }
function Stop-ProofApp {
    if ($proc -and !$proc.HasExited) {
        # A core outlives its app to keep terminals. This run's core ends with it.
        Send 'call core.retire {"when":"now"}'; $null = Until '"event":"reply","name":"core.retire"' 5
        Send 'quit'; if (!$proc.WaitForExit(15000)) { $proc.Kill(); $proc.WaitForExit() }
    }
    # The core, its shims and their children run from this run's own folder.
    $end = (Get-Date).AddSeconds(10)
    do {
        $left = @(Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith($scratch,[StringComparison]::OrdinalIgnoreCase) })
        if (!$left.Count) { return }
        Start-Sleep -Milliseconds 250
    } while ((Get-Date) -lt $end)
    $left | Stop-Process -Force; $left | Wait-Process -Timeout 10
}
function Boot($linuxHome) {
    # The app gives the distribution its private home: WSL takes HOME from the
    # account, and WSL 3.0.5 ignores one sent through WSLENV. USERPROFILE, HOME,
    # host state, webview data, Git config and the project's hooks are private.
    # The app's views keep their data under the private USERPROFILE. No folder is named to
    # WebView2 itself: it would give every view that one folder, and it refuses a preview
    # there, whose own browser profile has other options.
    $child = @{ALIGN52_DATA="$scratch\data"; ALIGN52_PASSIVE='1'; USERPROFILE="$scratch\profile";
        APPDATA="$scratch\roaming"; LOCALAPPDATA="$scratch\local";
        HOME="$scratch\profile"; ALIGN52_WSL_HOME=$linuxHome; GIT_CONFIG_GLOBAL="$scratch\gitconfig"; GIT_CONFIG_NOSYSTEM='1'}
    Start-App $App $child 900
    Wait-Page 'window.__ws?.ui.ready' 'installed workspace did not start'
    # A build that ignores the private home would roll out into the person's own.
    # Stop before anything connects unless the app names this home for the distribution.
    $named = @((Rpc 'host.environments_discover' @{}).discovered | Where-Object { $_.source -eq 'wsl' -and $_.name -ceq $Distribution })
    Need ($named.Count -eq 1 -and $named[0].home -ceq $linuxHome) 'this build cannot give WSL a private home'
}
function Loss($switch) {
    if ($switch -eq '--shutdown' -and @(Distributions).Count -ne 1) {
        Skip 'global shutdown could affect a second registered distribution'
    }
    Connect $target
    $term = Open-Shell
    Type-Line "stty -echo; printf 'before-%s\n' loss"
    Wait-Page "__ws.text($(Json $term))?.includes('before-loss')" 'shell did not reach the pre-loss marker'
    if ($switch -eq '--terminate') { & wsl.exe --terminate $Distribution *> $null }
    else { & wsl.exe --shutdown *> $null }
    Need ($LASTEXITCODE -eq 0) 'WSL lifecycle operation failed'
    Connect $target
    $quoted = Json $term
    Wait-Page "(__ws.text($quoted)?.includes('before-loss') || __ws.records.terminals.get($quoted)?.state === 'exited' || /lost|closed|ended|disconnected/i.test(document.querySelector('.srow[data-id=' + CSS.escape($quoted) + ']')?.innerText || ''))" 'session neither returned nor explained its loss'
    if ((Js "__ws.records.terminals.get($quoted)?.state") -eq 'running') {
        $command = Json "printf 'after-%s\n' loss"
        $null = Value "(__ws.engines.get($quoted).term.input($command+String.fromCharCode(13),true),true)"
        Wait-Page "__ws.text($quoted)?.includes('after-loss')" 'returned terminal did not accept new input'
        'same terminal returned and accepted input'
    } else {
        # A terminal without an agent shows its state as a sign, and the sign's name is the word.
        $row = "document.querySelector('.srow[data-id='+CSS.escape($quoted)+']')"
        $said = "[$row`?.innerText, $row`?.querySelector('.st[aria-label]')?.getAttribute('aria-label'), document.querySelector('.pane.focus')?.innerText].join(' ')"
        Wait-Page "/lost|closed|ended|exited|stopped|not running|disconnected/i.test($said)" 'a stopped session had no visible explanation'
        'workspace displayed the terminal loss'
    }
}
$marker = [guid]::NewGuid().ToString('N')
$scratch = Join-Path ([IO.Path]::GetTempPath()) "align52-proof-$marker"
$leaf = "Proof $([char]0xfc) $([char]0x03b2)"
$localTarget = '00000000-0000-0000-0000-000000000000'
$proc=$null; $zone=$null; $other=$null; $extra=$null
try {
    $null = New-Item -ItemType Directory -Path $scratch
    # Windows finds a profile's data folders under USERPROFILE and names none that is absent.
    # The app keeps a preview's browser profile there, so the private profile has them.
    foreach ($dir in 'profile\AppData\Local','profile\AppData\Roaming','roaming','local','data') { $null = New-Item -ItemType Directory -Path (Join-Path $scratch $dir) }
    $zone = Guest @('allocate',$marker)
    $null = Guest @('prepare',$zone,$marker,$provider[0],$provider[1])
    # Prove the distribution honours the app's route to a private home before rollout can write.
    function Verify-Isolation($candidate) {
        Need ((Guest @('verify-home',$candidate,$marker) $candidate) -eq 'isolated') 'WSL did not isolate HOME'
        Need ((Guest @('verify-login',$candidate,$marker) $candidate) -eq 'isolated') 'login shell did not preserve the disposable home and profile'
    }
    Verify-Isolation $zone
    $repo = Join-Path $scratch $leaf
    $oldGlobal=$env:GIT_CONFIG_GLOBAL; $oldSystem=$env:GIT_CONFIG_NOSYSTEM
    try {
        $env:GIT_CONFIG_GLOBAL="$scratch\gitconfig"; $env:GIT_CONFIG_NOSYSTEM='1'
        & git -c init.templateDir= init -q $repo
        Need ($LASTEXITCODE -eq 0) 'private Windows checkout failed'
        [IO.File]::WriteAllText((Join-Path $repo 'proof.md'),"Proof file $marker")
        & git -C $repo add proof.md
        Need ($LASTEXITCODE -eq 0) 'private proof file could not be staged'
        & git -C $repo -c user.name=Proof -c user.email=proof@example.invalid -c core.hooksPath=NUL -c commit.gpgsign=false commit -qm Proof
        Need ($LASTEXITCODE -eq 0) 'private seed commit failed'
        & git -C $repo remote add origin "https://example.invalid/$marker.git"
        Need ($LASTEXITCODE -eq 0) 'private checkout origin could not be set'
    } finally { $env:GIT_CONFIG_GLOBAL=$oldGlobal; $env:GIT_CONFIG_NOSYSTEM=$oldSystem }
    $mounted = LinuxPath $repo
    $null = Guest @('clone',$zone,$marker,$mounted,$leaf)
    Boot $zone
    $localProject = Rpc 'project.add' @{id=(ProjectId);folder=$repo}
    $name = 'WSL proof'
    $target = (Rpc 'host.environment_add' @{name=$name; hops=@(@{kind='wsl';distro=$Distribution})}).environment.id
    $agent=$provider[0]
    $null = Rpc 'put' @{c='prefs'; id='agent_commands'; patch=@(@{agent=$agent;command="A52_WSL_LAPTOP=present $agent"})}
    Case 'Discovery' {
        $found=(Rpc 'host.environments_discover' @{}).discovered | Where-Object source -eq 'wsl'
        foreach ($d in $v2) { Need ($found.name -contains $d.Name) 'a WSL 2 distribution was absent from discovery' }
        "$($v2.Count) WSL 2 distributions discovered"
    }
    Case 'WSL 1 refusal' {
        $one=@($distros | Where-Object Version -eq 1)
        if (!$one.Count) { Skip 'no WSL 1 distribution is installed' }
        # The production validator refuses version one before invoking it.
        $old=(Rpc 'host.environment_add' @{name='WSL 1 refusal';hops=@(@{kind='wsl';distro=$one[0].Name})}).environment.id
        $null=Rpc 'host.environment_connect' @{target=$old}
        Wait-Page "JSON.stringify(__ws.envStore.rollouts.get($(Json $old))).includes('This distribution uses WSL 1. Convert it to WSL 2 to connect.')" 'exact refusal sentence missing'
        'This distribution uses WSL 1. Convert it to WSL 2 to connect.'
    }
    Case 'First and second rollout' {
        # Observe both attempts from the local page so navigation cannot lose a progress event.
        $q = Json $target
        $progress = "__ws.envStore.rollouts.get($q)"
        $null = Rpc 'host.environment_connect' @{target=$target;background=$true}
        Wait-Page "${progress}?.phase === 'ready'" 'cold rollout did not finish' 60
        $sent = Value "${progress}.sent"
        Need ($sent -gt 0) 'cold connection did not record transferred core bytes'
        $cold=Guest @('binary',$zone,$marker)
        $null=Rpc 'host.environment_remove' @{target=$target}
        $script:target=(Rpc 'host.environment_add' @{name=$name; hops=@(@{kind='wsl';distro=$Distribution})}).environment.id
        $q=Json $target
        $progress="__ws.envStore.rollouts.get($q)"
        $null=Rpc 'host.environment_connect' @{target=$target;background=$true}
        Wait-Page "${progress}?.phase === 'ready'" 'warm rollout did not finish' 60
        Need ((Value "(${progress}.sent || 0)") -eq 0) 'warm connection transferred core bytes'
        $warm=Guest @('binary',$zone,$marker)
        Need ($cold -and $cold -eq $warm) 'warm connection changed the verified Linux core'
        "cold transfer $sent bytes, warm transfer 0 bytes; inode, size and change time retained"
    }
    Connect $target
    $null = Rpc 'host.environment_command_set' @{target=$target;agent=$agent;command="A52_WSL_REMOTE=present $agent"}
    $remoteProject=Rpc 'project.add' @{id=(ProjectId);folder="$zone/$leaf"}
    $terminal=Open-Shell
    Case 'Spaces and non-ASCII paths' {
        Need ((Value "__ws.records.projects.get($(Json $remoteProject)).folder") -ceq "$zone/$leaf") 'remote project path changed'
        Type-Line "stty -echo; printf 'proof-path-%s\n' ok"
        Wait-Page "__ws.text($(Json $terminal))?.includes('proof-path-ok')" 'shell in Unicode project did not answer'
        'exact project path round-tripped'
    }
    Case 'Shell input, resize, colour and 1 MiB' {
        $tid=Json $terminal
        $before=Value "__ws.engines.get($tid).term.cols"
        Send 'resize workspace 820 680'
        Wait-Page "__ws.engines.get($tid).term.cols !== $before && __ws.records.terminals.get($tid).cols === __ws.engines.get($tid).term.cols" 'PTY size did not follow the window'
        $null=Value "(()=>{const t=__ws.engines.get($tid).term, write=t.write.bind(t), dec=new TextDecoder(); window.proofBytes='';t.write=(d,cb)=>{window.proofBytes+=typeof d==='string'?d:dec.decode(d,{stream:true});return write(d,cb)};return true})()"
        Type-Line "printf '\033[31mCOLORCELL\033[0m\npty-%s ' size; stty size"
        Wait-Page "(()=>{const b=__ws.engines.get($tid).term.buffer.active;for(let i=0;i<b.length;i++){const l=b.getLine(i),x=l.translateToString().indexOf('COLORCELL');if(x>=0 && l.getCell(x).getFgColor()===1)return true}return false})()" 'red cell missing'
        Wait-Page "(()=>{const t=__ws.engines.get($tid).term;return __ws.text($tid)?.includes('pty-size '+t.rows+' '+t.cols)})()" 'guest PTY disagreed with the rendered rows and columns'
        Type-Line "awk 'BEGIN {for(i=0;i<8192;i++) {for(j=0;j<127;j++) printf `"x`"; print `"`"}}'; printf 'burst-%s\n' finished"
        Wait-Page "window.proofBytes.includes('burst-finished')" 'output did not reach its barrier' 60
        Need ((Value $burstCount) -eq 8192) 'output line count changed'
        '8192 complete 128-byte lines, red cell and resize observed'
    }
    Case 'Agent login and start commands' {
        $null=Value "(__ws.startRemoteSession(__ws.records.projects.get($(Json $remoteProject)),$(Json $agent),$(Json $target),undefined,'Hello'),true)"
        Wait-Page "[...__ws.records.sessions.values()].some(s=>s.project_id===$(Json $remoteProject) && s.agent===$(Json $agent) && !!s.terminal_id)" 'agent session did not appear' 45
        $end=(Get-Date).AddSeconds(30)
        do {
            $observed=Guest @('marked',$zone,$marker)
            if ($observed -eq 'reached') { break }
            Start-Sleep -Milliseconds 250
        } while ((Get-Date) -lt $end)
        Need ($observed -eq 'reached') 'agent executable did not receive exactly the profile and environment markers'
        'private profile and environment markers reached the agent; laptop marker absent'
    }
    Case 'Private session terminal' {
        $mode = Guest @('agent-tty',$zone,$marker)
        Need ($mode -eq '600') 'agent terminal device permissions differ from 0600'
        'agent stdin is a terminal owned by the session user with mode 0600'
    }
    Case 'Prompt waits for folder trust' {
        $session = "[...__ws.records.sessions.values()].find(s=>s.project_id===$(Json $remoteProject) && s.agent===$(Json $agent))"
        $trust = "s && s.turn===0 && __ws.records.thoughts.get(s.thought_id)?.text==='Hello' && [...__ws.records.questions.values()].some(q=>q.session_id===s.id && q.reply_via==='terminal' && q.state==='open' && q.prompt.endsWith('is asking whether to trust this folder'))"
        Wait-Page "(s=>Boolean($trust))($session)" 'no folder-trust question with the first prompt waiting at turn zero' 45
        Wait-Page "Array.from(document.querySelectorAll('.strip.attn button')).some(k=>k.textContent.includes('Answer in ') && k.textContent.includes('terminal') && k.getBoundingClientRect().width)" 'folder-trust question key was missing'
        'trust question visible and first task present at turn zero'
    }
    $terminal=Open-Shell
    Case 'File preview' {
        $id=Rpc 'preview.open' @{terminal=$terminal;target="$zone/$leaf/proof.md"}
        Wait-Page "document.querySelector('[data-preview='+CSS.escape($(Json $id))+']')?.innerText.includes($(Json $marker))" 'file contents missing in workspace preview'
        'file marker rendered in the workspace'
    }
    Case 'Dev server preview' {
        & wsl.exe -d $Distribution --exec python3 --version *> $null
        if ($LASTEXITCODE) { Skip 'Python 3 is unavailable in the selected distribution' }
        $terminal=Open-Shell
        Type-Line "command -v python3 >/dev/null && python3 -c 'from http.server import HTTPServer,SimpleHTTPRequestHandler; h=HTTPServer((`"127.0.0.1`",0),SimpleHTTPRequestHandler);print(`"proof-port`",h.server_port,flush=True);h.serve_forever()'"
        $announced = AnnouncedPort "__ws.text($(Json $terminal))"
        Wait-Page $announced 'temporary server did not announce its port'
        $port=Value $announced
        $id=Rpc 'preview.open' @{terminal=$terminal;target="http://127.0.0.1:$port/proof.md"}
        Wait-Page "document.querySelector('[data-preview='+CSS.escape($(Json $id))+']') && __ws.text($(Json $terminal))?.includes('GET /proof.md HTTP/1.1')" 'workspace preview did not fetch its test URL' 30
        'window preview requested the marker file from the WSL loopback server'
    }
    Case 'Shared board offline replay' {
        # WSL owns the board. The Windows member stays up to queue the edit.
        $board=Rpc 'host.environment_project_link' @{first=@{target=$target;project_id=$remoteProject};member=@{target=$localTarget;project_id=$localProject}}
        if ($board.owner -ne $target) {
            $board=Rpc 'host.environment_board_transfer' @{project=$board.project;owner=$target}
        }
        Need ($board.owner -eq $target) 'WSL did not become the board owner'
        Connect $localTarget
        # Keep automatic reconnection from winning the race with the offline edit.
        # Only the private rollout directory is moved; the same journal is restored.
        $null=Guest @('hold-rollout',$zone,$marker)
        try {
            & wsl.exe --terminate $Distribution *> $null
            Need ($LASTEXITCODE -eq 0) 'selected distribution did not stop'
            Wait-Page "__ws.envStore.isTargetOffline($(Json $target))" 'offline board owner was not reported'
            # The page tells a queued receipt as a refusal that says the edit is queued.
            $edit=Json @{project_id=$localProject;edit=@{kind='save_note';id=$null;version=$null;text=$marker;place=$null;on=$null}}
            $receipt=Value "__ws.call('pages.edit',$edit).then(()=>'applied',e=>e.code+': '+e.message)"
            Need ($receipt -match '^gone: .+ Your board edit is queued\.$') 'board edit did not return a queued receipt'
        } finally { $null=Guest @('release-rollout',$zone,$marker) }
        Connect $target
        # The page reads the board as well, and a member answers one reading at a time.
        # A busy member is asked again; any other refusal fails the case.
        $q="__ws.call('pages.list',{project_id:$(Json $remoteProject)}).then(r=>r.notes.filter(n=>n.text===$(Json $marker)).length,e=>e.code==='busy'?-1:Promise.reject(e))"
        $notes={ param($least) $end=(Get-Date).AddSeconds(30); do { $n=Value $q; if ($n -ge $least) {break}; Start-Sleep -Milliseconds 250 } while ((Get-Date) -lt $end); $n }
        Need ((& $notes 1) -eq 1) 'queued note absent or duplicated'
        Connect $localTarget; Connect $target
        Need ((& $notes 0) -eq 1) 'reconnecting replayed the same edit twice'
        'one queued receipt and one matching owner note across two connections'
    }
    Case 'Distribution termination' { Loss '--terminate' }
    Case 'WSL shutdown' { Loss '--shutdown' }
    Case 'Docker sandbox' {
        if (!(Get-Command docker -ErrorAction SilentlyContinue)) { Skip 'Docker is not installed' }
        & docker info *> $null; if ($LASTEXITCODE) { Skip 'Docker daemon is unavailable' }
        # Prefer a cached Linux image and remove a newly pulled tag on exit.
        $image=@(& docker image ls --format '{{.Repository}}:{{.Tag}}' | Where-Object {$_ -match '^(alpine|debian|ubuntu):'} | Select-Object -First 1)
        $pulled = $false
        if (!$image.Count) {
            $image=@('alpine:latest')
            & docker pull $image[0] *> $null
            Need ($LASTEXITCODE -eq 0) 'Docker could not obtain the sandbox image'
            $pulled=$true
        }
        $sb=$null
        try {
            # Inside the cleanup's reach: a pulled image goes even when this switch fails.
            Connect $localTarget
            $sb=Rpc 'host.sandbox_start' @{project_id=$localProject;project_name='Proof';repo=$repo;image=$image[0];runtime='docker';network='none'}
            $sid=$sb.environment.id; Connect $sid
            $project=Rpc 'project.add' @{id=(ProjectId);folder='/work'}
            $null=Value "(__ws.show($(Json $project)),__ws.newTerminal($(Json $project)),true)"
            Wait-Page '__ws.engines.get(__ws.current()?.id)?.attached' 'sandbox terminal did not attach'
            Type-Line "printf 'sandbox-%s\n' ok"
            Wait-Page "__ws.text()?.includes('sandbox-ok')" 'sandbox terminal did not return output'
        } finally {
            try {
                if ($sb) {
                    Connect $localTarget
                    $ended=Rpc 'host.sandbox_end' @{sandbox=$sb.environment.id}
                    if ($ended.sandbox) { $null=Rpc 'host.sandbox_settle' @{sandbox=$sb.environment.id;keep=$false} }
                }
            } finally { if ($pulled) { & docker image rm $image[0] *> $null; Need ($LASTEXITCODE -eq 0) 'temporary image cleanup failed' } }
        }
        'disposable sandbox shell answered'
    }
    Case 'Sandbox preview' {
        if (!(Get-Command docker -ErrorAction SilentlyContinue)) { Skip 'Docker is not installed' }
        & docker info *> $null; if ($LASTEXITCODE) { Skip 'Docker daemon is unavailable' }
        # Debian and Ubuntu carry Perl in their base, which serves the marker file; nothing is pulled.
        $image=@(& docker image ls --format '{{.Repository}}:{{.Tag}}' | Where-Object {$_ -match '^(debian|ubuntu):'} | Select-Object -First 1)
        if (!$image.Count) { Skip 'no cached Debian or Ubuntu image' }
        $sb=$null
        try {
            Connect $localTarget
            # No network: the preview reaches the sandbox's loopback through the core's own channel.
            $sb=Rpc 'host.sandbox_start' @{project_id=$localProject;project_name='Proof';repo=$repo;image=$image[0];runtime='docker';network='none'}
            $sid=$sb.environment.id; Connect $sid
            $project=Rpc 'project.add' @{id=(ProjectId);folder='/work'}
            $terminal=Value "(__ws.show($(Json $project)),__ws.newTerminal($(Json $project)))"
            Wait-Page "__ws.engines.get($(Json $terminal))?.attached" 'sandbox terminal did not attach'
            Type-Line 'perl -MIO::Socket::INET -e ''$s=IO::Socket::INET->new(LocalAddr=>"127.0.0.1",LocalPort=>0,Listen=>5,ReuseAddr=>1) or die; $|=1; print "proof-port ",$s->sockport,"\n"; while($c=$s->accept){$l=<$c>; print $l; while(<$c>){last if /^\r?\n$/} print $c "HTTP/1.0 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 6\r\n\r\nproof\n"; close $c}'''
            $announced = AnnouncedPort "__ws.text($(Json $terminal))"
            Wait-Page $announced 'sandbox server did not announce its port'
            $port=Value $announced
            $id=Rpc 'preview.open' @{terminal=$terminal;target="http://127.0.0.1:$port/proof.md"}
            Wait-Page "document.querySelector('[data-preview='+CSS.escape($(Json $id))+']') && __ws.text($(Json $terminal))?.includes('GET /proof.md HTTP/1.1')" 'sandbox preview did not fetch its test URL' 30
        } finally {
            if ($sb) {
                Connect $localTarget
                $ended=Rpc 'host.sandbox_end' @{sandbox=$sb.environment.id}
                if ($ended.sandbox) { $null=Rpc 'host.sandbox_settle' @{sandbox=$sb.environment.id;keep=$false} }
            }
        }
        'window preview requested the marker file from a sandbox with no network'
    }
    Case 'Secondary drive home' {
        $drive=@(Get-PSDrive -PSProvider FileSystem | Where-Object { $_.Root -match '^[A-Za-z]:\\$' -and $_.Root.Substring(0,2) -ne $env:SystemDrive -and ([IO.DriveInfo]$_.Root).DriveType -eq 'Fixed' } | Select-Object -First 1)
        if (!$drive.Count) { Skip 'no mounted secondary fixed drive' }
        # Case runs in a child scope. Keep both owned paths for the outer
        # finally even if preparing or connecting the second home fails.
        $script:extra=(New-Item -ItemType Directory -Path (Join-Path $drive[0].Root "align52-proof-$marker")).FullName
        $mount=LinuxPath $extra
        Need ($mount -match '^/mnt/[a-z]/') 'secondary drive has no WSL drive-letter mount'
        $script:other=Guest @('allocate',$marker,$mount)
        $null=Guest @('prepare',$other,$marker,$provider[0],$provider[1])
        Verify-Isolation $other
        # A Windows drive under WSL keeps no folder private and holds no socket. The app says
        # so in place of connecting; the page stays on this computer.
        $refusal='Align52 cannot run from the home folder of this environment: the folder cannot be kept private or cannot hold a socket, as on a Windows drive under WSL.'
        Stop-ProofApp; Boot $other
        $null = Value "(void __ws.call('host.environment_connect',{target:$(Json $target)}),true)"
        Wait-Page "JSON.stringify(__ws.envStore.rollouts.get($(Json $target))).includes($(Json $refusal))" 'exact refusal sentence missing' 60
        Need (Value "__ws.records.activeTarget === $(Json $localTarget)") 'the page left this computer for a home it refused'
        $refusal
    }
} catch {
    $why=if ($_.Exception.Message.StartsWith('proof|')) { $_.Exception.Message.Substring(6) } else { "setup or shared dependency failed at script line $($_.InvocationInfo.ScriptLineNumber)" }
    Write-Host "Proof interrupted: $why"
    foreach ($n in $caseNames) { if (!$results.Contains($n)) { Result $n 'cannot run' $why } }
    $script:interrupted=$true
} finally {
    function Cleanup($step,[scriptblock]$body) {
        try { & $body } catch { $script:interrupted=$true; Write-Host "Cleanup failed: $step" }
    }
    Cleanup 'private app' { Stop-ProofApp }
    if ($zone) {
        Cleanup 'private processes' {
            & wsl.exe --terminate $Distribution *> $null
            Need ($LASTEXITCODE -eq 0) 'distribution did not stop'
        }
        Cleanup 'distribution fixture' { $null=Guest @('cleanup',$zone,$marker) }
    }
    if ($other) { Cleanup 'mounted fixture' { $null=Guest @('cleanup',$other,$marker) } }
    if ($extra -and (Test-Path -LiteralPath $extra)) { Cleanup 'secondary-drive directory' { [IO.Directory]::Delete($extra) } }
    if (Test-Path -LiteralPath $scratch) { Cleanup 'Windows fixture' { Remove-Item -LiteralPath $scratch -Recurse -Force } }
}
if ($interrupted -or @($results.Values | Where-Object { $_.StartsWith('fail:') }).Count) { exit 1 }
