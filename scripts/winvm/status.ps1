# “Terminals first”. Operate only the disposable fixture host and its tray popup.
param([Parameter(Mandatory)][string]$App,[Parameter(Mandatory)][string]$Core,[Parameter(Mandatory)][string]$Driver,[string]$Evidence)
$ErrorActionPreference='Stop'
. $Driver
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public class FixtureTray {
  [DllImport("user32",CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent,IntPtr prev,string cls,string title);
  public static IntPtr Taskbar() { return FindWindowEx(IntPtr.Zero,IntPtr.Zero,"Shell_TrayWnd",null); }
  public static IntPtr Overflow() {
    var w=FindWindowEx(IntPtr.Zero,IntPtr.Zero,"TopLevelWindowForOverflowXamlIsland",null);
    return w!=IntPtr.Zero?w:FindWindowEx(IntPtr.Zero,IntPtr.Zero,"NotifyIconOverflowWindow",null);
  }
  [DllImport("user32")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr mode);
  [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr win,out int pid);
  [DllImport("user32")] public static extern bool PostMessage(IntPtr win,uint msg,IntPtr w,IntPtr l);
  [DllImport("user32")] static extern IntPtr SendMessage(IntPtr win,uint msg,IntPtr w,IntPtr l);
  [DllImport("user32",CharSet=CharSet.Unicode)] static extern int GetMenuString(IntPtr menu,uint item,StringBuilder text,int size,uint flags);
  [DllImport("user32")] public static extern IntPtr GetForegroundWindow();
  [StructLayout(LayoutKind.Sequential)] struct IconId { public uint size; public IntPtr window; public uint id; public Guid guid; }
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left,Top,Right,Bottom; }
  [DllImport("shell32")] static extern int Shell_NotifyIconGetRect(ref IconId icon,out Rect rect);
  public static Rect Location(IntPtr window) {
    // The tray library allocates its own numeric IDs before registering the item.
    var id=new IconId { size=(uint)Marshal.SizeOf<IconId>(), window=window };
    for(uint n=1;n<=16;n++) {
      id.id=n; Rect rect;
      if(Shell_NotifyIconGetRect(ref id,out rect)==0)return rect;
    }
    return new Rect();
  }
  public static IntPtr Window(string cls,int pid) {
    IntPtr at=IntPtr.Zero; int owner;
    while ((at=FindWindowEx(IntPtr.Zero,at,cls,null))!=IntPtr.Zero) {
      GetWindowThreadProcessId(at,out owner); if(owner==pid) return at;
    }
    return IntPtr.Zero;
  }
  [DllImport("user32")] public static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32")] public static extern bool SetCursorPos(int x,int y);
  [DllImport("user32")] public static extern IntPtr WindowFromPoint(System.Drawing.Point point);
  [DllImport("user32")] public static extern void mouse_event(uint flags,uint dx,uint dy,uint data,UIntPtr extra);
  [DllImport("user32")] public static extern void keybd_event(byte key,byte scan,uint flags,UIntPtr extra);
  public static void Talk(bool down) {
    byte[] sequence=down?new byte[]{0x11,0x12,0x10,0x56}:new byte[]{0x56,0x10,0x12,0x11};
    foreach(byte key in sequence)keybd_event(key,0,down?0u:2u,UIntPtr.Zero);
  }
  // One local transcription request. The fixture drains the audio before returning the words.
  public static int SpeechOnce() {
    var listener=new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback,0);
    listener.Start();
    int port=((System.Net.IPEndPoint)listener.LocalEndpoint).Port;
    System.Threading.Tasks.Task.Run(async () => {
      try {
        using (var client=await listener.AcceptTcpClientAsync())
        using (var stream=client.GetStream()) {
          var header=new StringBuilder();
          while (header.Length<16384 && !header.ToString().EndsWith("\r\n\r\n")) {
            int c=stream.ReadByte(); if(c<0)return; header.Append((char)c);
          }
          var length=System.Text.RegularExpressions.Regex.Match(header.ToString(),@"(?im)^Content-Length:\s*(\d+)");
          if(!length.Success)return;
          var buffer=new byte[8192]; int remaining=int.Parse(length.Groups[1].Value);
          while (remaining>0) {int count=await stream.ReadAsync(buffer,0,Math.Min(buffer.Length,remaining));if(count==0)return;remaining-=count;}
          string body="{\"text\":\"Record a cue\"}";
          byte[] reply=Encoding.ASCII.GetBytes("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: "+body.Length+"\r\nConnection: close\r\n\r\n"+body);
          await stream.WriteAsync(reply,0,reply.Length);
        }
      } finally {listener.Stop();}
    });
    return port;
  }
  public static string First(IntPtr win) {
    var menu=SendMessage(win,0x1e1,IntPtr.Zero,IntPtr.Zero);
    var label=new StringBuilder(512); GetMenuString(menu,0,label,512,0x400); return label.ToString();
  }
}
'@
$tmp=Join-Path $env:TEMP ('align52-status-'+[guid]::NewGuid())
$project=Join-Path $tmp 'Tea card'
$agent=Join-Path $tmp 'agents'
$homeDir=Join-Path $tmp 'home'
New-Item -ItemType Directory $project,$agent,$homeDir | Out-Null
Copy-Item $Core "$agent\fixture-agent.exe"
Copy-Item $Core "$agent\fixture.exe"
Set-Content "$project\clock.steps" "event:ready`nevent:turn_started`nask:Which cue starts the timer?`nevent:turn_finished:Cue checked"
function Save-StatusIcon([string]$phase) {
    if(-not $Evidence){return}
    $tray=[FixtureTray]::Window('tray_icon_app',$proc.Id)
    $r=[FixtureTray]::Location($tray)
    $w=$r.Right-$r.Left
    $h=$r.Bottom-$r.Top
    if($w -le 0 -or $h -le 0 -or $w -gt 80 -or $h -gt 80){Write-Host "The shell exposes no visible tray rectangle during $phase";return}
    # Explorer can return the overflow arrow instead of a hidden icon. Only
    # record the small rectangle if the system identifies this visible icon.
    Add-Type -AssemblyName WindowsBase,PresentationCore,UIAutomationClient,UIAutomationTypes
    $point=[System.Windows.Point]::new($r.Left+$w/2,$r.Top+$h/2)
    $name=[System.Windows.Automation.AutomationElement]::FromPoint($point).Current.Name
    $toggle=$null
    try {
      if($name -notlike 'Align52*'){
        # Open only Explorer's overflow button. Leave its expansion as we found
        # it and never capture the rest of the taskbar or another program's icon.
        $bar=[System.Windows.Automation.AutomationElement]::FromHandle([FixtureTray]::Taskbar())
        $auto=[System.Windows.Automation.AutomationElement]
        foreach($match in @(
          [System.Windows.Automation.PropertyCondition]::new($auto::AutomationIdProperty,'ChevronIcon')
          [System.Windows.Automation.PropertyCondition]::new($auto::ClassNameProperty,'SystemTray.ChevronIconView')
          [System.Windows.Automation.PropertyCondition]::new($auto::NameProperty,'Show hidden icons')
          [System.Windows.Automation.PropertyCondition]::new($auto::NameProperty,'Hidden icons menu')
        )){
          $button=$bar.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$match)
          if($button -and $button.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$toggle)){break}
        }
        if($toggle){
          $toggle.Invoke()
          Start-Sleep -Milliseconds 250
          $r=[FixtureTray]::Location($tray)
          $w=$r.Right-$r.Left
          $h=$r.Bottom-$r.Top
          $point=[System.Windows.Point]::new($r.Left+$w/2,$r.Top+$h/2)
          $name=[System.Windows.Automation.AutomationElement]::FromPoint($point).Current.Name
          $flyout=[FixtureTray]::Overflow()
          if($name -notlike 'Align52*' -and $flyout -ne [IntPtr]::Zero){
            $panel=$auto::FromHandle($flyout)
            foreach($known in 'Align52 recording','Align52 — a terminal waits','Align52'){
              $match=[System.Windows.Automation.PropertyCondition]::new($auto::NameProperty,$known)
              $mine=$panel.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$match)
              if($mine){
                $bounds=$mine.Current.BoundingRectangle
                $r.Left=[int]$bounds.Left;$r.Top=[int]$bounds.Top
                $w=[int]$bounds.Width;$h=[int]$bounds.Height
                $name=$auto::FromPoint([System.Windows.Point]::new($r.Left+$w/2,$r.Top+$h/2)).Current.Name
                break
              }
            }
          }
        }
      }
      if($name -notlike 'Align52*' -or $w -le 0 -or $h -le 0 -or $w -gt 80 -or $h -gt 80){
        Write-Host "The fixture tray icon is in overflow during $phase";return
      }
      $bits=[Drawing.Bitmap]::new($w,$h)
      $graphics=[Drawing.Graphics]::FromImage($bits)
      try {
        $graphics.CopyFromScreen($r.Left,$r.Top,0,0,$bits.Size)
        $bits.Save("$Evidence\icon-$phase.png",[Drawing.Imaging.ImageFormat]::Png)
        Write-Host "Visible native tray icon during ${phase}: $name"
      } finally {$graphics.Dispose();$bits.Dispose()}
    } finally {if($toggle){$toggle.Invoke()}}
}
function Mark-Film([string]$words,[switch]$WorkspaceFrame,[string]$Phase='rest') {
    if($Evidence){
        $row=@{time=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();words=$words;phase=$Phase}
        Add-Content -LiteralPath "$Evidence\events.jsonl" -Value ($row | ConvertTo-Json -Compress)
        if($WorkspaceFrame){
            # CapturePreview sees the fixture's WebView even when the other fixture covers it.
            $file=Join-Path $Evidence ("view-{0}.png" -f $row.time)
            Send "snapshot workspace $file"
            $snapshot=Until '"event":"snapshot"' 8
            if(-not $snapshot -or -not (ConvertFrom-Json $snapshot).ok){throw 'The fixture window could not be recorded'}
        }
    }
}
function Status {
    Send 'state'
    $s=ConvertFrom-Json (Until '"event":"state"' 5)
    if ('workspace' -notin $s.windows -or @($s.windows | Where-Object { $_ -notin 'workspace','new-session' }).Count) {throw "Unexpected windows: $($s.windows)"}
    $s.status
}
function Await-Status([scriptblock]$test) {
    for($i=0;$i -lt 80;$i++) { $s=Status; if(& $test $s){return $s}; Start-Sleep -Milliseconds 120 }
    throw "Status did not arrive: $($s | ConvertTo-Json -Compress)"
}
function Only-Menu([string]$want,[string]$phase='rest') {
    $helper=[FixtureTray]::Window('tray_icon_app',$proc.Id)
    if($helper -eq [IntPtr]::Zero){throw 'No fixture tray icon window'}
    # The right-button release Shell sends to this fixture's tray icon.
    [void][FixtureTray]::PostMessage($helper,6002,1,0x205)
    for($i=0;$i -lt 40;$i++) {
        $menu=[FixtureTray]::Window('#32768',$proc.Id)
        if($menu -ne [IntPtr]::Zero){break}
        Start-Sleep -Milliseconds 100
    }
    if($menu -eq [IntPtr]::Zero){throw 'The native tray menu did not open'}
    $label=[FixtureTray]::First($menu)
    if($label -notlike $want){throw "Unexpected first native menu item: $label"}
    Mark-Film $label -Phase $phase
    if($Evidence){Start-Sleep -Milliseconds 750}
    Write-Host "Native menu: $label"
    $menu
}
[void][FixtureTray]::SetThreadDpiAwarenessContext([IntPtr](-4))
$peer=[Windows.Forms.Form]::new()
$peer.Text='Align52 foreground fixture'
function Show-Peer {
    $peer.TopMost=$true
    $peer.Show()
    $peer.Activate()
    [void][FixtureTray]::SetForegroundWindow($peer.Handle)
    [Windows.Forms.Application]::DoEvents()
    if ([FixtureTray]::GetForegroundWindow() -ne $peer.Handle) {
        $point=$peer.PointToScreen([Drawing.Point]::new(24,24))
        if ([FixtureTray]::WindowFromPoint($point) -ne $peer.Handle){throw 'The fixture window cannot receive the foreground click'}
        $cursor=[Windows.Forms.Cursor]::Position
        try {
            [void][FixtureTray]::SetCursorPos($point.X,$point.Y)
            [FixtureTray]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
            [FixtureTray]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
            Start-Sleep -Milliseconds 150
        } finally {[Windows.Forms.Cursor]::Position=$cursor}
    }
    if ([FixtureTray]::GetForegroundWindow() -ne $peer.Handle){throw 'Windows did not focus the foreground fixture'}
    $peer.TopMost=$false
}
$vars=@{HOME=$homeDir;USERPROFILE=$homeDir;CLAUDE_CONFIG_DIR="$homeDir\.claude";CODEX_HOME="$homeDir\.codex";ALIGN52_DATA="$tmp\data";ALIGN52_PICK=$project;ALIGN52_CORE_EXE=$Core;ALIGN52_CORE_BUILD=(Get-Content (Join-Path (Split-Path $Core) 'build.txt') -Raw).Trim();PATH="$agent;$env:SystemRoot\System32;$env:SystemRoot\System32\WindowsPowerShell\v1.0"}
try {
    Start-App $App $vars 180
    if(-not (Until '"event":"ready"' 30)){throw 'The fixture host did not start'}
    Send 'call put {"c":"prefs","id":"setup_hidden","patch":true}'
    Send 'call agents.detect {}'
    for($i=0;$i -lt 60;$i++){
        if ((Js '!!window.__ws?.ui.ready' 2) -eq $true){break}
        Start-Sleep -Milliseconds 150
    }
    $folder=$project.Replace('\','\\')
    $null=Js "__ws.call('project.add',{id:__ws.uuid7(),folder:'$folder'})"
    for($i=0;$i -lt 40;$i++) {
      $projectId=Js "[...__ws.records.projects.values()].find(p=>p.kind==='folder')?.id"
      if($projectId){break}; Start-Sleep -Milliseconds 200
    }
    if(-not $projectId){throw ('The fixture project did not open: '+(($seen | Select-Object -Last 16) -join ' '))}
    if($Evidence){
        [void](New-Item -Force -ItemType Directory $Evidence)
        Send 'state'
        $window=(ConvertFrom-Json (Until '"event":"state"' 5)).workspace
        $film=Start-ThreadJob -FilePath "$PSScriptRoot\status-film.ps1" -ArgumentList $proc.Id,$window,$Evidence
        Mark-Film 'Align52 at rest' -WorkspaceFrame
        Save-StatusIcon 'rest'
        for($i=0;$i -lt 60 -and -not (Get-ChildItem $Evidence -Filter '*.png');$i++){Start-Sleep -Milliseconds 100}
    }
    Write-Host "Rest: $((Status).description); windows: workspace"
    Show-Peer
    $null=Js "__ws.call('thought.capture',{id:__ws.uuid7(),project_id:'$projectId',agent:'fixture',source:'typed',text:'script:clock.steps',strokes:[]})"
    $s=Await-Status {param($row) $row.prompts.Count -eq 1}
    $term=$s.prompts[0].terminal
    Save-StatusIcon 'waiting'
    $menu=Only-Menu '*Fixture*Tea card*Which cue starts the timer?*' 'waiting'
    foreach($key in 0x28,0x0D){[void][FixtureTray]::PostMessage($menu,0x100,$key,0);[void][FixtureTray]::PostMessage($menu,0x101,$key,0)}
    $keyboard=$false
    for($i=0;$i -lt 40 -and -not $keyboard;$i++){
      $keyboard=Js "(__ws.current()?.id==='$term' && document.activeElement===__ws.engines.get('$term')?.term.textarea)"
      if(-not $keyboard){Start-Sleep -Milliseconds 120}
    }
    if(-not $keyboard){throw 'The selected terminal did not receive the keyboard'}
    Mark-Film 'The waiting terminal has the keyboard' -WorkspaceFrame -Phase waiting
    Send 'affirm'
    $null=Await-Status {param($row) $row.description -eq 'Align52'}
    Show-Peer
    $null=Js "__ws.call('put',{c:'prefs',id:'talk_key',patch:{control:true,alt:true,shift:true,meta:false,code:'KeyV'}})"
    $port=[FixtureTray]::SpeechOnce()
    $null=Js "__ws.call('put',{c:'prefs',id:'speech_by',patch:{model:'fixture',server:'http://127.0.0.1:$port'}})"
    Send 'where behind'
    Send 'capture'
    $tone=$false
    for($i=0;$i -lt 12 -and -not $tone;$i++){
        $tone=Js "Boolean(window.__speech && (__speech.talk.source='tone'))" 2 'new-session'
    }
    if(-not $tone){throw 'The fixture could not install its synthetic input in New session'}
    Send 'where system'
    Show-Peer
    if ([FixtureTray]::GetForegroundWindow() -ne $peer.Handle){throw 'The talk key requires the foreground fixture'}
    try {
        [FixtureTray]::Talk($true)
        $s=Await-Status {param($row) $row.level -gt 0 -and $row.description -eq 'Align52 recording'}
        Mark-Film "Recording. Native meter level $($s.level)" -WorkspaceFrame -Phase recording
        Save-StatusIcon 'recording'
        if($Evidence){Start-Sleep -Milliseconds 700}
        Write-Host "Recording from the system talk key: $($s.level); windows: workspace"
    } finally {[FixtureTray]::Talk($false)}
    $s=Await-Status {param($row) $row.description -eq 'Align52' -and $null -eq $row.level}
    $sent=$false
    for ($i=0;$i -lt 50 -and -not $sent;$i++) {
        $sent=Js "document.querySelector('#session-sheet textarea')?.value === 'Record a cue'" 5 'new-session'
        if (-not $sent){Start-Sleep -Milliseconds 150}
    }
    if(-not $sent){throw 'The synthetic words did not arrive in the New session prompt'}
    Mark-Film 'Record a cue in New session' -WorkspaceFrame -Phase sent
    Save-StatusIcon 'sent'
    $null=Js "__ws.call('put',{c:'prefs',id:'speech_by',patch:{model:'fixture',server:'http://127.0.0.1:1'}})"
    Send 'talk-down'
    $null=Await-Status {param($row) $row.level -gt 0}
    Send 'talk-up'
    $errorShown=$false
    for($i=0;$i -lt 50 -and -not $errorShown;$i++){
        $errorShown=Js "document.querySelector('.speech-failure span')?.textContent === 'Align52 could not reach the speech service.'" 5 'new-session'
        if(-not $errorShown){Start-Sleep -Milliseconds 150}
    }
    if(-not $errorShown){throw 'New session did not show the speech service failure'}
} finally {
    if($Evidence -and $film){
        [void](New-Item -Force -ItemType File "$Evidence\stop")
        [void](Wait-Job $film -Timeout 8)
        Receive-Job $film
        Remove-Job $film -Force
    }
    $peer.Close()
    if($proc -and -not $proc.HasExited){
      Send 'call core.retire {"when":"now"}'; Send 'quit'
      if(-not $proc.WaitForExit(5000)){$proc.Kill($true)}
    }
    Start-Sleep -Milliseconds 500
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
