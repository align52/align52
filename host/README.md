# Align52 (host)

The Tauri host runs the workspace in `ui/` on the Rust core in `core/`. On macOS it provides a native status item. Windows and Linux provide the same waiting-terminal menu in the system tray.

## Build and run

    host/scripts/build.sh --open

It builds the pages, the core and the host, and opens `host/target/bundles.noindex/release/bundle/macos/Align52.app`. Needs Rust, Node 22 and macOS 13 or later.

The app's identity is `com.align52.app`, and it keeps everything in `~/Library/Application Support/Align52` (`%LOCALAPPDATA%\Align52` on Windows): the core's database, the core's copy of itself in `bin/<build>/`, the host's device key, and `host.json` (the workspace window's frame). A build run from here is the same app with the same folder; the checks give theirs a temporary one (`ALIGN52_DATA`).

Closing the last window leaves the status menu and global shortcuts available. Open Align52 from the menu or the Dock to return to the workspace. Quit with ⌘Q. Running terminal sessions stay with their core.

### A review copy beside it

    host/scripts/build-review.sh [--open]

builds `host/target/review.noindex/release/bundle/macos/Align52 Review.app`: the same app, with the host's `review` feature and `tauri.review.conf.json` over `tauri.conf.json`, to try a change while Align52 runs. Its identity is `com.align52.app.review`, and everything of it is in `~/Library/Application Support/Align52 Review` (Windows: `%LOCALAPPDATA%\Align52 Review`): its own core and database, socket or pipe, copy of the core and device key.

## What works

- **The status menu.** A waiting agent puts an amber dot on Align52’s icon. Its menu entry names the agent, project and first prompt line. Choosing the entry opens its terminal. Background voice capture shows the input level. A failed recording leaves its reason first in the menu until the next capture.
- **Project and models.** The Project tab displays the shared plan, pictures and packages. The Composer starts in the selected project. Settings › Models connects the helper and offers a compatible local model for an agent run.
- **The workspace window**, in Instrument (`design/ui-directions/NOTES.md`; tokens in `ui/src/tokens.css`):
  - Panes with tabs: New terminal (⌘T, or ＋ at the end of the tabs), Split right (⌘D) and Split down (⇧⌘D), nested in both directions; drag a divider to resize, double-click to balance; drag a tab onto a terminal to share its space, or onto tabs to join them; the focused pane's tab lit, the others' terminals stepped back. No per-pane toolbar: a tab's right-click opens the system's menu with Find, Copy, Paste, text size, Move tab to…, Keep running in background, Stop and Close; the window's menu and keys do the same.
  - Terminals: xterm.js on the core's streams, in one look, Default: Instrument's black, a GitHub-dark palette, Hack 14 with the Nerd Fonts symbols, both shipped with the app, set at the nearest size whose cells are a whole number of pixels wide (so blocks and box lines join) and with every colour kept legible on what it is drawn over; Settings › Terminal sets another installed family, the size and the line height. ⌘C and ⌘V (bracketed paste, no Enter added); ⌘+, ⌘−, ⌘0 per terminal, remembered in the layout; Find in terminal (⌘F); Release mouse capture. Links: a web address, a path that exists (from the terminal's folder; with `:line` and `:line:column` as compilers print them) and a hyperlink a program prints itself are links while ⌘ is held: underlined under the pointer, ⌘-click opens (a web address in the browser, a file of text in the default text editor), ⇧⌘-click shows a file in Finder; where a link's text is not its target, the target stands at the terminal's foot. A plain click is always the program's.
  - A waiting terminal shows its agent’s prompt in the window. A finished task’s Result tab shows the files and lets the person discard a kept change.
  - Ending a running session gives ten seconds to undo. New task, Find and Settings open from the window’s existing controls and shortcuts.
  - The sidebar lists open projects and sessions. Scratch and For later lead to saved work.
  - Opening the window restores the project. Agent work takes place in terminal panes.
  - The arrangement is the project's `layouts` record; a terminal it does not mention (a run the core started) gets a place in the selected pane.
  - Previews beside a terminal (`design/ui-directions/NOTES.md`, section 12): ⌘-click on a link shows a web address of this machine, a picture, a PDF, a page or Markdown in a pane at the terminal's right, a tab for each (⌥⌘-click opens it elsewhere instead, ⇧⌘-click shows a file in Finder); an agent shows what it made with `align52 preview <file or address>`, without taking the keyboard. ⌘P moves between a terminal and its preview, ⌘R reloads it, ⌘W closes it. A page, a PDF and a local address are shown in a frame the host holds to this machine (`src/frames.rs`): it reaches nothing of the app, loads nothing from the network, and is stopped where it tries to leave, with the address offered for the browser. On Windows frames are not held yet, so a page there is offered to the browser or the editor.
  - Settings: the capture key and the hold-to-talk key (recorded; refused in a sentence where the system, another app or the rule of a shortcut says no), how long finished thoughts are kept, the terminal's two colour switches, and text size.
- **Appearance.** Text size sets the workspace type. Effects controls motion in the workspace and working agent marks.
- **Speech on this Mac.** Settings › Speech › On this Mac downloads a model once (Whisper large-v3 turbo, 574 MB, from huggingface.co, checked against its checksum, kept in the data folder's `models/`, removable there). After that, with no speech service chosen, what you say while you hold ⌥Space or the microphone is turned into text on this Mac and sent nowhere: the words appear a sentence or two behind while you speak, and the rest well under a second after you let go. Nothing of it runs while you are not speaking. See design §8, "On this device".
- **Keyboard.** A focus move by script never shows a focus ring.

## Windows

    pwsh host\scripts\build.ps1 [-Target x86_64|aarch64]

It builds the pages, the core and the host and puts what runs into one folder, `host\target\<target>-pc-windows-msvc\release\Align52\`, and the same folder into a zip beside it: `align52-app.exe` (not `Align52.exe`, which Windows would not tell from the core's name), the core (`align52.exe`), Microsoft's console (`conpty.dll`, `OpenConsole.exe`: the core's terminals run in it, `core/scripts/conpty.ps1`) and the licences. Needs Rust with the target, Visual Studio Build Tools and Node; to run, the WebView2 runtime that Windows 11 has. The app keeps everything in `%LOCALAPPDATA%\Align52`. `-Installer` also makes the installer (below).

The Windows host uses WebView2 for the workspace, the native notification area for its status menu and the core’s named pipe for its connection. The ARM64 native tray fixture is `scripts/winvm/status.ps1` in the repository root.

Nothing for Windows is code-signed, by choice: a downloaded copy is stopped by SmartScreen until the person chooses to run it ("Release" below). Microsoft's two files keep Microsoft's signature.

## Release

`.github/workflows/release.yml`, from a tag `v<x.y.z>`: the Mac app for Apple silicon, sealed and notarised, as a disk image and as the updater's pack; Windows x64 as an installer (Tauri's NSIS, for the person alone, so no administrator is asked and the updater can replace it) and as the zip above, neither code-signed; the updater's feed (`latest.json`); all of it as a draft GitHub Release, which the owner publishes. Run by hand, or by a push to `release-dry-run`, it is a dry run: signed ad hoc, not notarised, nothing published.

- **The site's pictures**: review the scenes against the app and update changed captures before release. Run `node scripts/render-site.cjs` to refresh tokens, the Guide raster and the snapshot stamp. Commit the updates. The release checks the stamp with `node scripts/verify-pages.cjs --fresh --stamp`.
- **Sealing** (`scripts/sign-mac.sh`, `scripts/check-signed.sh`): every program in the bundle signed with the hardened runtime from the inside out; the app with the microphone and Apple Events (`entitlements/app.plist` says why), the core and the speech helper with nothing. Tauri's own signing gives every program the same entitlements, so it is not used. The check lists every program in the bundle and fails on one unsigned, unhardened, with other entitlements or unknown. On a person's Mac only ad hoc: `host/scripts/sign-mac.sh <app>`.
- **Notarising and the disk image** (`scripts/release-mac.sh`): the app is notarised and stapled, the disk image made from it, signed, notarised and stapled, and the stapled app packed for the updater and signed with the updater's key.
- **Opening at login** (`src/login.rs`, Settings › Thoughts): the system's own item, read back from the system and never stored. On the Mac `SMAppService.mainAppService`, listed in System Settings › General › Login Items (only a bundled, signed copy; any other says so in its row); on Windows the person's Run entry with `--login` for the installed app, no administrator, listed in Startup apps. A review build and a check's run never ask the system. Started at login the app opens no window, only the status icon. The checks test the decision and the call that would be made; none registers anything.
- **The updater** (`src/update.rs`, `ui/src/workspace/update.tsx`): Tauri's, with a key pair of its own; its public key is `plugins.updater.pubkey` in `tauri.conf.json`, its private key only in the repository's secrets. Only the release workflow's builds look (`ALIGN52_UPDATES`): when Settings › About is shown, and at the first capture of a day, while About's Check for new versions is on (the `update_checks` preference, on by default); off, only when the person presses Check now there (`host.update {look, now}`); never at start, never on a timer. A new version is said in About and in one quiet line in the rail, and installed only from About: on the Mac in place, then the app restarts; on Windows the installer runs and opens the app again. The core and its sessions run on either way.
- **The install lines** (`site/install.sh`, `site/install.ps1`; `scripts/install-check.sh`, `scripts/install-check.ps1`): each release also carries `Align52_aarch64.dmg` and `Align52_x64-setup.exe`, copies of the disk image and the installer by names without the version, and `SHA256SUMS`, the SHA-256 of every file of the release (a dry run makes and checks them too). `curl -fsSL https://align52.com/install.sh | sh` and `irm https://align52.com/install.ps1 | iex` take those copies through `releases/latest/download/`, check them against `SHA256SUMS` (the Mac's also Apple's notarisation and the team in its signature, which is `TEAM_ID` in `install.sh` and installs nothing while empty) and install for the person alone, never as an administrator; on Windows that avoids SmartScreen's stop, since a file a script fetched carries no mark of the internet. The checks try every refusal with stand-ins, and a signed run of the release workflow tries the Mac's accepting path on the image it has just notarised. The order is: publish the release, then merge into `main`; the push to `main` publishes the site (`verify-and-publish.yml`, only while the newest published release has those files and `TEAM_ID` is set, otherwise it says why and leaves the site as it is; Run workflow on `main` does the same by hand) and then runs the Mac line on that release.

## Deliberately missing

Previews of a folder, of sound and of film, Notebook, Session history and Activity, local voices, screen context, notifications, and terminal themes other than Default.

## How it fits together

- `src/core.rs`: the data folder, the copy of the core, the device key, start on demand with `start.lock` as `core/src/client.rs` does it, and the host's own connection (it watches `glance` and sends `input`).
- `src/main.rs`: the bridge of design §12. Each page gets its own core connection, said hello to by the host with its device key; after that the bytes pass through untouched both ways (`bridge_open`, `bridge_send`) and `host.*` calls are answered here (`bridge_host`): `host.show`, `host.ready`, `host.pick`, `host.clipboard`, `host.open`, `host.capture_key` and `host.where`.
- `src/presence.rs`: where Align52 shows itself (plan, "Where Align52 shows itself"): the rule, a pure function of which app is in front, what the window shows, the waiting question, full screen and the system, tested on both systems; "the window in front" decided once, from the system's own notices, and told to both pages at once.
- `src/keys.rs`: the capture key. It is the core's `capture_key` preference, registered when the records arrive and whenever they change; `host.capture_key` lets Settings change it and hear at once when the system refuses a key, which leaves the old one working.
- `src/open.rs`: `host.open` and its rule, which is the host's and not the page's: a web address (http or https), or something that exists inside a folder the person opened in Align52 or a copy Align52 made of one, with every link on the way followed first. A file of text opens in the default text editor; anything else, any folder, and anything on request is shown in Finder. Nothing is ever run, and everything else is refused in a sentence. The host knows the folders from the core (`projects`, on its own connection).
- `src/workspace.rs`: the workspace window, its frame, the application menu with the About panel's notices, and Dock reopening.
- `src/speech.rs`, `speech/engine.cpp`: speech on this Mac (on Windows the host says it is not available, and voice needs a speech service). The page records as it does for a speech service and hands the samples to the host, which starts `align52-speech` (whisper.cpp, built by `scripts/build-speech.sh`; needs cmake, or python3 to fetch one) for that one dictation and passes its lines back; and the model's download, check and removal.
- `src/tray.rs` draws the mark, waiting dot and input meter, subscribes to changes from the host’s core link, and opens the selected terminal. `src/native.rs` provides the macOS folder panel and clipboard.
- `src/windows.rs` supplies Windows pipes, clipboard, power state, folder dialog, WebView2 frame confinement and snapshots. `src/linux.rs` supplies the GTK folder dialog and clipboard.
- `../ui/`: the pages (`npm run check` type-checks them and tests the shared client and the layout model).

## Checks

    cd ui && npm run check
    cd host && cargo clippy -- -D warnings && cargo fmt --check && cargo test
    host/scripts/smoke.sh        # the workspace and global capture using the fixture agent
    SPEECH_MODEL=<ggml-large-v3-turbo-q5_0.bin> host/scripts/smoke.sh   # the same, and speech on this Mac with the real model, from a file you fetched
    host/scripts/smoke.sh --only Settings   # the app's start and the sections whose names hold these words (comma between several); no headless checks: a step that fails now and then, in a loop
    node scripts/speech-check.cjs && node scripts/speech-app-check.cjs   # speech on this Mac alone: the page (headless), then the app
    node scripts/models-check.cjs          # helper settings and the ordinary and local run pickers
    host/scripts/measure.sh      # idle cost with the workspace on one idle terminal, launch, typing delay, a burst; after build.sh
    node scripts/native-status-check.cjs   # from the repository root on macOS
    host/scripts/gpu.sh          # what the graphics processor costs, state by state; takes over the screen for about 15 minutes (below)

`smoke.sh` and `measure.sh` drive the app only through its debug channel (`ALIGN52_DEBUG=1`: one command per line on standard input) and run it passive (`ALIGN52_PASSIVE=1`: a passive run is never given the microphone, whatever a check asks for, so voice in a check is a tone or a recording handed to the page; no window ever takes the keyboard, the app stays out of the Dock and the menu bar, the person's pointer is not watched, and Copy and Paste use a pasteboard of their own), so they are safe to run while you work. A passive window opens behind the app in use; `--front` on any of the node scripts (the debug channel's `front`) puts it in front of the other apps' windows for the run, without taking the keyboard. A passive run is never put in front by the system either, so a check says where the window is as the system would (`where front|behind|system`, `where full on|off`), presses a key from any app as the system tells of it (`hotkey capture|j|y|n`) and clicks elsewhere (`elsewhere`); `where` alone logs where Align52 is. `snapshot <page> <file>` on that channel writes a picture of a page as the app itself draws it, with no screen recording permission involved (`SHOTS=<folder> host/scripts/smoke.sh`).

## What the graphics processor costs

Run `host/scripts/gpu.sh --dry-run` to see the current measurement states. A live graphics-cost measurement needs an awake, unlocked display. The status menu’s correctness is exercised separately by the native fixtures.
