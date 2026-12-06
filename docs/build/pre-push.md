# Align52 4.0.0 pre-push checks

Local release rehearsal on Apple silicon, macOS 27.0.1. Each row follows a step of the checked-in workflow. The hosted Mac jobs target macOS 26. The native smoke scripts were reviewed and syntax-checked without taking desktop input.

The 3.0 part view and its status-window check were removed before this release. The board lane exercises the 4.0 page UI against the fixture core.

## verify-and-publish.yml

### changes

| Workflow step | Local result |
| --- | --- |
| actions/checkout@v6 | Passed locally using the requested worktree. The Actions checkout itself needs a runner. |
| Release and deployment rules | Repaired the hook-test inventory. All 14 workflow tests and 400 assertions passed. |
| No whitespace errors in the tip commit | Passed git diff --check against the parent of the release tip. |
| Select checks for the landing range | Passed the range calculation with a simulated main push. All twelve worker jobs are selected. |

### site

| Workflow step | Local result |
| --- | --- |
| actions/checkout@v6 | Passed locally using the requested worktree. The Actions checkout itself needs a runner. |
| ./.github/actions/browser-tools | Passed the locked root npm install and the Chromium and WebKit installation. The hosted browser cache and Linux system package installation need their runners. |
| The site's scripts parse | Passed Node syntax checks on every site script. |
| Install links match the release filenames | Passed scripts/install-names.sh, also covered by the Mac installer lane. |
| Build the site | Passed scripts/build-site.py. |
| Verify the landing page and guide in Chromium and WebKit | Passed both guide tests and the landing page, guide and story checks in Chromium and WebKit. |
| actions/upload-artifact@v4 | Skipped the failure-only upload. |
| actions/upload-pages-artifact@v4 | Skipped hosted upload. The generated Pages directory passed local verification. |

### core

| Workflow step | Local result |
| --- | --- |
| actions/checkout@v6 | Passed locally using the requested worktree. The Actions checkout itself needs a runner. |
| Install Rust | Passed using the installed stable toolchain. The runner installs its own copy. |
| Format | Passed cargo fmt --check on the shared sources. |
| Lint | Passed Linux x86_64 GNU cargo check and strict Clippy for the workspace and every target using Linux headers. |
| Put Microsoft's console beside the core | Skipped on non-Windows runners by the workflow condition. |
| Test | Skipped native Linux execution. The Mac ran the shared workspace suite. |
| Test (Windows, without Git Bash's HOME and tools) | Skipped by the non-Windows runner condition. |

### win_core

| Workflow step | Local result |
| --- | --- |
| actions/checkout@v6 | Passed locally using the requested worktree. The Actions checkout itself needs a runner. |
| Install Rust | Passed using the installed stable toolchain. The runner installs its own copy. |
| Format | Passed cargo fmt --check on the shared sources. |
| Lint | Repaired Unix-only test helpers. Windows x64 GNU cargo check, build and strict Clippy passed. |
| Put Microsoft's console beside the core | Partially checked. Cross-built the core and verified the NuGet archive and both x64 binaries by SHA-256. Windows validates Authenticode and stages the native console. |
| Test | Skipped by the Windows runner condition. |
| Test (Windows, without Git Bash's HOME and tools) | Skipped native Windows execution. The PowerShell parser accepted the PATH and HOME setup. |

### mac_core

| Workflow step | Local result |
| --- | --- |
| actions/checkout@v6 | Passed locally using the requested worktree. The Actions checkout itself needs a runner. |
| Install Rust | Passed using the installed stable toolchain. The runner installs its own copy. |
| Format | Passed cargo fmt --check on the shared sources. |
| Lint | Passed strict Clippy. |
| Put Microsoft's console beside the core | Skipped on non-Windows runners by the workflow condition. |
| Test | Passed cargo test --workspace --no-fail-fast. The suite reported 560 passes and 15 ignored entries. |
| Test (Windows, without Git Bash's HOME and tools) | Skipped by the non-Windows runner condition. |

### behavior

| Workflow step | Local result |
| --- | --- |
| actions/checkout@v6 | Passed locally using the requested worktree. The Actions checkout itself needs a runner. |
| ./.github/actions/browser-tools | Passed the locked root npm install and the Chromium and WebKit installation. The hosted browser cache and Linux system package installation need their runners. |
| Build the pages | Passed locked UI installation and Vite production build. |
| Types and tests | Passed TypeScript and all 173 UI tests. |
| The page scripts parse | Passed Node syntax checks on the tracked CommonJS scripts. |
| Page protocol and generated types | Passed all 33 protocol tests including the generated TypeScript comparison. |

### board

| Workflow step | Local result |
| --- | --- |
| actions/checkout@v6 | Passed locally using the requested worktree. The Actions checkout itself needs a runner. |
| ./.github/actions/browser-tools | Passed the locked root npm install and the Chromium and WebKit installation. The hosted browser cache and Linux system package installation need their runners. |
| Build the pages | Passed locked UI installation and Vite production build. |
| ./.github/actions/compiler-cache | Passed local sccache 0.19.0 initialization, statistics and compiler-wrapper checks. Hosted cache access needs Actions. |
| Real-core page checks | Passed the real-core board check in Chromium and WebKit. |
| actions/upload-artifact@v4 | Skipped the failure-only upload. |
| actions/upload-artifact@v4 | Skipped hosted timing upload. |

### interface

| Workflow step | Local result |
| --- | --- |
| actions/checkout@v6 | Passed locally using the requested worktree. The Actions checkout itself needs a runner. |
| ./.github/actions/browser-tools | Passed the locked root npm install and the Chromium and WebKit installation. The hosted browser cache and Linux system package installation need their runners. |
| Build the pages | Passed locked UI installation and Vite production build. |
| Browser checks | Passed all ten layout tests. |
| actions/upload-artifact@v4 | Skipped the failure-only upload. |
| actions/upload-artifact@v4 | Skipped hosted timing upload. |

### workspace_pages

| Workflow step | Local result |
| --- | --- |
| actions/checkout@v6 | Passed locally using the requested worktree. The Actions checkout itself needs a runner. |
| ./.github/actions/browser-tools | Passed the locked root npm install and the Chromium and WebKit installation. The hosted browser cache and Linux system package installation need their runners. |
| Build the pages | Passed locked UI installation and Vite production build. |
| Browser checks | Passed two hook tests, 24 page-service tests and the cell wire test. The external interpreter case is ignored by default. |
| actions/upload-artifact@v4 | Skipped the failure-only upload. |
| actions/upload-artifact@v4 | Skipped hosted timing upload. |

### host

| Workflow step | Local result |
| --- | --- |
| actions/checkout@v6 | Passed locally using the requested worktree. The Actions checkout itself needs a runner. |
| actions/setup-node@v4 | Passed with Node 22.22.3. Hosted provisioning and cache restoration need Actions. |
| ./.github/actions/compiler-cache | Passed local sccache 0.19.0 initialization, statistics and compiler-wrapper checks. Hosted cache access needs Actions. |
| Install Rust | Passed using the installed stable toolchain. The runner installs its own copy. |
| Format | Passed cargo fmt --check on the shared sources. |
| Build the app (pages, core, host) | Passed the arm64 app build with embedded pages and core. |
| Lint | Passed strict native Clippy. |
| Native host, status menu and voice meter | Passed all 59 native host tests. |
| The app carries its core and its identity, and seals with every program in it signed | Passed bundle identity, executable, nested signatures and ad hoc sealing checks. |

### smoke

| Workflow step | Local result |
| --- | --- |
| actions/checkout@v6 | Passed locally using the requested worktree. The Actions checkout itself needs a runner. |
| ./.github/actions/browser-tools | Passed the locked root npm install and the Chromium and WebKit installation. The hosted browser cache and Linux system package installation need their runners. |
| ./.github/actions/compiler-cache | Passed local sccache 0.19.0 initialization, statistics and compiler-wrapper checks. Hosted cache access needs Actions. |
| Install Rust | Passed using the installed stable toolchain. The runner installs its own copy. |
| Install the pages' tools | Passed the locked UI npm install. |
| Smoke (the real app on the fixture agent, passive, in a temporary data folder) | Skipped native execution at the owner’s request. Updated and syntax-checked both smoke scripts. The separate headless checks for typography, Settings, links, capture, voice and speech passed. |
| actions/upload-artifact@v4 | Skipped the hosted failure capture. |

### mac_install

| Workflow step | Local result |
| --- | --- |
| actions/checkout@v6 | Passed locally using the requested worktree. The Actions checkout itself needs a runner. |
| actions/setup-node@v4 | Passed with Node 22.22.3. Hosted provisioning and cache restoration need Actions. |
| scripts/install-check.sh | Passed every stand-in case, including checksum refusal, replacement and rollback. |

### win_install

| Workflow step | Local result |
| --- | --- |
| actions/checkout@v6 | Passed locally using the requested worktree. The Actions checkout itself needs a runner. |
| ./scripts/install-check.ps1 | Skipped native PowerShell installer execution. Parsed the script and checked its tracked dependencies and asset names. |

### checks

| Workflow step | Local result |
| --- | --- |
| actions/checkout@v6 | Passed locally using the requested worktree. The Actions checkout itself needs a runner. |
| Compare every result with the path plan | Passed the comparison logic with modeled job results and its failure cases in the workflow tests. GitHub supplies the actual dependency outcomes. |

### deploy

| Workflow step | Local result |
| --- | --- |
| actions/checkout@v6 | Passed locally using the requested worktree. The Actions checkout itself needs a runner. |
| actions/setup-node@v4 | Passed with Node 22.22.3. Hosted provisioning and cache restoration need Actions. |
| The newest release has what the site offers, the Mac line names Align52's team, and the pictures are fresh | Passed the team pin, site stamp and three one-byte public release asset requests. The current published release is 3.0.0. Publish the 4.0.0 release before deploying the 4.0.0 site. |
| Deploy checked Pages artifact | Skipped deployment. GitHub deploys the authorized main-branch artifact. |

### mac-line

| Workflow step | Local result |
| --- | --- |
| actions/checkout@v6 | Passed locally using the requested worktree. The Actions checkout itself needs a runner. |
| The Mac line, into a folder of this run's | Passed the published 3.0.0 download, checksum, notarization, team validation, temporary installation and strict code signature verification. App launch was disabled. |

## release.yml

### plan

| Workflow step | Local result |
| --- | --- |
| The secrets a signed run needs are there | Skipped access to production signing secrets. The dry path uses a disposable key. |
| actions/checkout@v6 | Passed locally using the requested worktree. The Actions checkout itself needs a runner. |
| The Mac line names Align52's team | Passed the ten-character team ID check. |
| The site's pictures show this app | Passed verify-pages --fresh --stamp after the final UI changes. |
| plan | Passed the tag and dispatch cases with simulated event inputs. Both select 4.0.0 and set the expected signing and publishing flags. |
| The updater's public key is in tauri.conf.json | Passed the updater public-key check. |
| dry | Passed disposable key generation, output encoding and key-file cleanup using the pinned Tauri CLI. |

### mac

| Workflow step | Local result |
| --- | --- |
| actions/checkout@v6 | Passed locally using the requested worktree. The Actions checkout itself needs a runner. |
| actions/setup-node@v4 | Passed with Node 22.22.3. Hosted provisioning and cache restoration need Actions. |
| Install Rust | Passed using the installed stable toolchain. The runner installs its own copy. |
| This runner is Apple silicon | Passed the arm64 architecture check. |
| Build the app | Passed the 4.0.0 updater-enabled build with a disposable public key. |
| Import the Developer ID certificate | Skipped Developer ID keychain operations. |
| Put the App Store Connect key where notarytool reads it | Skipped App Store Connect key setup. |
| Seal, notarise, make the disk image and the updater's pack | Passed the ad hoc app, disk image, compressed updater and detached signature build. Production signing and notarization require release secrets. |
| What Apple's tools say of the app | Passed strict codesign and nested executable checks. The ad hoc artifacts lack Apple notarization as expected. |
| The Mac line installs the disk image just notarised | Skipped the signed-4.0.0 installation. Stand-ins passed and the live 3.0.0 image passed separately. |
| What is in the bundle, and its size | Passed bundle inspection. The 28 MiB app contains the host, core and speech helper. |
| Forget the keychain and the key | Passed dry-key cleanup. The rehearsal created no signing keychain. |
| actions/upload-artifact@v4 | Skipped hosted artifact transfer. |

### windows

| Workflow step | Local result |
| --- | --- |
| actions/checkout@v6 | Passed locally using the requested worktree. The Actions checkout itself needs a runner. |
| actions/setup-node@v4 | Passed with Node 22.22.3. Hosted provisioning and cache restoration need Actions. |
| Install Rust | Passed using the installed stable toolchain. The runner installs its own copy. |
| Build the folder, its zip and the installer | Partially checked. The x64 GNU host and core cross-checked. Native x64 MSVC, WebView2, NSIS and packaging need Windows. |
| The installer holds the app, the core, Microsoft's console and the licences | Skipped inspection of an actual NSIS installer. Checked exact resource paths and pinned ConPTY binaries. |
| Sign the installer for the updater, and gather what is published | Skipped native installer signing. The local signer and feed verified a Windows fixture using the dry key. |
| actions/upload-artifact@v4 | Skipped hosted artifact transfer. |

### publish

| Workflow step | Local result |
| --- | --- |
| actions/checkout@v6 | Passed locally using the requested worktree. The Actions checkout itself needs a runner. |
| actions/download-artifact@v4 | Skipped hosted artifact transfer. The local feed rehearsal used the Mac package and signed Windows fixture bytes. |
| The updater's feed, every signature checked against the key the app is built with | Passed feed assembly and signature verification with the Mac updater and Windows stand-in. The supplied tag text was read from the notes file. |
| Copies by fixed names, and SHA256SUMS over every file | Passed both fixed aliases, strict SHA-256 verification and the complete rehearsal-file inventory. |
| A draft release of the tag, which the owner publishes | Skipped draft release creation. |
| A dry run publishes nothing | Passed the dispatch plan with publishing disabled. |
| actions/upload-artifact@v4 | Skipped hosted artifact transfer. |

## Release limits

The branch still reaches earlier commits containing private material. The public 3.0.0 tag also contains project records and some usage figures. Publishing this branch requires a separate history decision. Native Windows and Linux execution, the desktop smoke run, production signing, notarization and hosted publication remain unverified.
