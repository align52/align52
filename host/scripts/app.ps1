# Dot-sourced by smoke.ps1 and scripts\winvm\desktop.ps1: the built app started with its debug
# channel, one command per line on its standard input and one line of JSON per event on its
# standard output. Start-App leaves $proc, the app's process, and $seen, every line it printed
# that Until has read so far.
function Start-App([string]$Exe, [hashtable]$Environment, [int]$Seconds) {
    $start = [Diagnostics.ProcessStartInfo]::new($Exe)
    $start.UseShellExecute = $false
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    # The app reads and writes UTF-8. A console's own code page would garble a path outside ASCII,
    # and the app stops reading commands at the first line that is not UTF-8.
    $utf8 = [Text.UTF8Encoding]::new($false)
    $start.StandardInputEncoding = $utf8; $start.StandardOutputEncoding = $utf8; $start.StandardErrorEncoding = $utf8
    $start.Environment['ALIGN52_DEBUG'] = '1'
    foreach ($name in $Environment.Keys) { $start.Environment[$name] = $Environment[$name] }
    $script:lines = [Collections.Concurrent.ConcurrentQueue[string]]::new()
    $script:proc = [Diagnostics.Process]::new()
    $proc.StartInfo = $start
    $script:seen = [Collections.Generic.List[string]]::new()
    $null = Register-ObjectEvent $proc OutputDataReceived -MessageData $lines -Action { if ($EventArgs.Data) { $Event.MessageData.Enqueue($EventArgs.Data) } }
    $null = Register-ObjectEvent $proc ErrorDataReceived -MessageData $lines -Action { if ($EventArgs.Data) { $Event.MessageData.Enqueue("stderr: $($EventArgs.Data)") } }
    $null = $proc.Start()
    $proc.BeginOutputReadLine()
    $proc.BeginErrorReadLine()
    $script:deadline = (Get-Date).AddSeconds($Seconds)
    $script:asked = 0
}

# The next line the app prints that matches, within the run's time; every line is kept.
function Until($pattern, $seconds = 10) {
    $until = (Get-Date).AddSeconds($seconds)
    if ($until -gt $deadline) { $until = $deadline }
    while ($true) {
        $line = $null
        while ($lines.TryDequeue([ref]$line)) {
            $seen.Add($line)
            if ($line -match $pattern) { return $line }
        }
        if ((Get-Date) -ge $until -or $proc.HasExited) { return $null }
        Start-Sleep -Milliseconds 50
    }
}
function Send($line) { $proc.StandardInput.WriteLine($line); $proc.StandardInput.Flush() }
# The value of an expression in the workspace page, or in another page of the app; $null when
# the page does not answer in time. Each question carries a mark and only the answer with that mark is taken: one
# that came too late (the page cannot answer while a menu of the system's is open) is never read as the answer to
# the next.
function Js($expr, $seconds = 5, $page = 'workspace') {
    $script:asked++
    $mark = "q$asked"
    Send "eval $page Promise.all(['$mark', ($expr)])"
    $until = (Get-Date).AddSeconds($seconds)
    while ((Get-Date) -lt $until) {
        $line = Until '"event":"report"' ([Math]::Max(0.2, ($until - (Get-Date)).TotalSeconds))
        if (-not $line) { return $null }
        $data = (ConvertFrom-Json $line).data
        if ($data -is [array] -and $data.Count -eq 2 -and $data[0] -eq $mark) { return $data[1] }
    }
    $null
}
