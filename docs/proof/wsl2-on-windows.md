# Windows 11 preview with WSL 2

Paste the following prompt into Claude Code or Codex running in PowerShell in your Align52 checkout. Replace `DISTRO` with the exact name of the WSL 2 distribution you authorize the proof to start and stop. Save work in that distribution and close Align52 first.

## Prompt

Run the Align52 4.1 preview proof on this Windows 11 x64 laptop. Use PowerShell, this checkout’s Git origin and the distribution `DISTRO`. You may install the verified preview for the current Windows user, run tests, write findings and post one GitHub issue comment. Keep the owner’s checkouts, sign-ins, shell profiles and WSL settings intact. Use the proof kit’s private folders for its product sessions. The selected distribution can be terminated. Global shutdown is permitted only when it is the sole registered distribution.

1. **Check the laptop before changing anything.** Check Windows 11 x64, PowerShell 7, Git 2.41 or newer, an authenticated GitHub CLI with access to the origin and its Actions artifacts, stable x64 MSVC Rust with Cargo, rustfmt and Clippy, Node 22 and npm. Check that the Visual Studio C++ build tools and WebView2 runtime are installed. Run `wsl.exe --list --verbose`. Check the named distribution is version 2 and that Git and a Claude Code or Codex executable exist inside it. Check for Python 3 there for the dev-server case, Docker for the sandbox case, an additional fixed drive for the drive case, and an existing WSL 1 distribution for its refusal case. These last four are case prerequisites. List every missing item. Stop before installation or checkout changes if a shared prerequisite is missing. Do not install tools, register/convert a distribution, change execution policy or edit a profile to make the proof pass.

2. **Choose exactly one release rehearsal.** Read `git remote get-url origin`. Derive the GitHub hostname and owner/repository from that exact URL (support HTTPS and SSH). Pass that repository explicitly with `gh --repo` or `-R` on repository commands. Verify the signed-in account can read it. Use these commands, with `$repo` set to the origin-derived repository. Check the exit status of every native command.

   ```powershell
   $run = @(gh run list -R $repo --workflow 'Release Align52' --branch release-dry-run --status success --limit 1 --json databaseId,headSha,headBranch,conclusion | ConvertFrom-Json)[0]
   if (!$run -or $run.headBranch -ne 'release-dry-run' -or $run.conclusion -ne 'success') { throw 'No successful preview rehearsal' }
   $staging = Join-Path ([IO.Path]::GetTempPath()) ('align52-preview-' + [guid]::NewGuid().ToString('N'))
   $null = New-Item -ItemType Directory -Path $staging
   gh run download $run.databaseId -R $repo -n windows -D "$staging/windows"
   if ($LASTEXITCODE) { throw 'Windows artifact unavailable' }
   gh run download $run.databaseId -R $repo -n feed -D "$staging/feed"
   if ($LASTEXITCODE) { throw 'Checksum artifact unavailable' }
   $installers = @(Get-ChildItem "$staging/windows" -File -Recurse -Filter 'Align52_*_x64-setup.exe')
   $sums = @(Get-ChildItem "$staging/feed" -File -Recurse -Filter SHA256SUMS)
   if ($installers.Count -ne 1 -or $sums.Count -ne 1) { throw 'Unexpected artifact contents' }
   $setup = $installers[0]
   $pattern = '^([A-Fa-f0-9]{64}) [ *]' + [regex]::Escape($setup.Name) + '$'
   $entry = @(Select-String -LiteralPath $sums[0].FullName -Pattern $pattern)
   if ($entry.Count -ne 1 -or (Get-FileHash -Algorithm SHA256 $setup.FullName).Hash -ine $entry[0].Matches[0].Groups[1].Value) { throw 'Installer checksum mismatch' }
   $installed = Start-Process -FilePath $setup.FullName -ArgumentList '/S' -Wait -PassThru
   if ($installed.ExitCode) { throw "Installer exit $($installed.ExitCode)" }
   ```

   Read the current-user uninstall entry at `HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Align52`. Verify `align52-app.exe` exists in its InstallLocation. Keep the installer filename, SHA-256, run ID and full head SHA for the findings. If the run's artifacts expired or the hash is absent, record that failure and stop. Remove only the staging folder you just created in a `finally` block.

3. **Test what was installed.** Fetch `release-dry-run` from the same origin. Clone it into a new private checkout or use a clean, separate Git worktree pinned to `$run.headSha`. Verify `git rev-parse HEAD` equals that SHA. Save findings later in the checkout where this prompt started. Keep uncommitted changes and existing branches intact. Read the checked-out workflow, kit and Rust manifests. Confirm it contains `scripts/proof/wsl2.ps1`. Run its self-tests and preflight with the selected distribution. Keep the resulting counts and unavailable reasons.

   Run the Windows CI suite as in `.github/workflows/verify-and-publish.yml` and `scripts/winvm/run.ps1`. Use a private test home/data directory, the x64 MSVC Rust target and the checkout’s bundled-ConPTY setup. Keep ordinary Windows Git on PATH, remove HOME and the Unix tools that come with Git Bash from the test process. From `core` run `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo build --locked`, `.\scripts\conpty.ps1 -Target x86_64 -Into target/debug`, then `cargo test --locked --workspace --no-fail-fast`. From `ui` run `npm ci`, `npm run check` and `npm run build`. Use the installed package’s two Linux resources and manifest for the checked-out host if necessary, as the checkout’s Windows build script does. Run the normal host tests. Run every real-WSL host test with this opt-in command from the checkout root. Confirm it actually ran at least one test.

   ```powershell
   $env:ALIGN52_PROOF_DISTRO = 'DISTRO'
   cargo test --locked --manifest-path host/Cargo.toml live_wsl2 -- --ignored --nocapture
   ```

4. **Exercise the installed preview.** From the same revision, set `$app` to the verified executable from step 2. Run `.\scripts\proof\wsl2.ps1 -SelfTest`, then `.\scripts\proof\wsl2.ps1 -Preflight -Distribution 'DISTRO'`, then `.\scripts\proof\wsl2.ps1 -Distribution 'DISTRO' -App $app`. Preserve the case name, outcome and its evidence. In the fresh WSL folder, check that the agent’s trust question appears in the question key at turn zero with the first task present and that its terminal device belongs to the session user with mode 0600. Codex and Antigravity ask once per folder. Changing an environment’s address clears its start commands. For a low-space sandbox stop, the one-second free-space check triggers cleanup of untracked files from the sandbox copy, largest first. Review names the removed files. The driver uses the installed workspace, its own preview, provider process, transport and board calls. It starts the app with `ALIGN52_WSL_HOME` set to a disposable folder in the distribution, which the app uses as the home of everything it starts there. It stops before connecting if the build does not name that home in discovery. That home holds no sign-in: the driver leaves the app’s sign-in check of the agent unanswered, so the app starts the agent, and it marks Claude Code’s first run there as done, so the folder’s trust question comes first. The drive case expects a refusal: a home on a Windows drive can neither be kept private nor hold a socket, and the app says so in place of connecting. If it reports a failure or a missing prerequisite, collect the observed evidence, run independent cases where possible and leave the failure for the owner. Never change product code or work around a failure unless the owner explicitly requests that in the issue.

5. **Leave one report.** Write `align52-wsl2-findings.md` in the original checkout. Include the release run and SHA, checksum result, OS build and tool versions, actual Rust/UI test totals and every live case, including skips. Summarize failure symptoms, the product sentence and safe evidence such as sizes, counts and exit codes. Omit machine and user names, distribution names that identify a person, private URLs, home paths, environment values, keys, tokens and raw transcripts. Remove transient checkout/build/download folders created by this proof, preserving the original checkout, installed preview and findings.

   Look up the issue titled exactly **4.1.0 preview on Windows with WSL 2** in the origin repository using `gh issue list -R $repo --state all --search '"4.1.0 preview on Windows with WSL 2" in:title' --json number,title,url` and compare the title exactly. Create it if missing with that exact title and a short purpose in its body. Post the redacted Markdown file once with `gh issue comment <number> -R $repo --body-file align52-wsl2-findings.md`. If a response is lost, check the thread for the same report before retrying. Give the owner the findings path and comment URL.
