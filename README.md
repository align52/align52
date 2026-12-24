<h1><img src="assets/brand/readme-ident.gif" width="600" alt="Align52"></h1>

- [User guide](site/docs/index.html)
- [Pages and project storage](docs/build/pages-contract.md)
- [Host and distribution](host/README.md)

## What Align52 gives you

- **Board** ([Guide](https://align52.com/docs/#board)): Each project keeps one sorted board beside the project's terminals, with page tabs, closed live pages behind Run page, in-place checklists, drag order, card links, notes in page cards, project notes under a Notes key and an idea bin. An agent can request a run with `align52 show FILE --run "reason"`. The Run page key pulses until the device runs that generation, or stays lit with reduced motion.
- **Agents and feedback** ([Guide](https://align52.com/docs/#agents)): Claude Code, Codex, Antigravity, OpenCode and Pi share seven page commands, kit.css styling, Send to agent with maker priority and masked start commands per agent and environment. Changing an environment’s address clears its start commands. Codex and Antigravity ask once per folder whether you trust it. Align52 shows the question, and a prompt entered in a New tab waits behind the agent’s start-up questions. An agent that cannot start or be observed is named with the cause and cannot be chosen in a New tab.
- **Sessions and terminals** ([Guide](https://align52.com/docs/#sessions-and-workspace)): Terminals, pages and the board stand side by side in panes, a tab moves to a window of its own, and live sessions return after a restart, update or reboot. Scrollback search, New session model choices, four dark themes, the sidebar foot and speech at the keyboard without auto-sending belong to every workspace. The committing action uses a bright key, other actions use raised keys, and row and toolbar controls use quiet keys.
- **Statistics** ([Guide](https://align52.com/docs/#statistics)): Statistics reports exact Input, Output, Reasoning and cache tokens, public API list-price value, provider limits with device shares, live session timelines and twelve months of local agent history, by Day, Week, Month or Range, for all machines or one.
- **Environments** ([Guide](https://align52.com/docs/#environments)): A session on an SSH host, Docker container or jump-host chain looks and behaves like a local session in the same sidebar, with automatic verified Linux rollout and remote previews on macOS 14 or newer and Windows. Remote agents use the target’s login environment. Linked checkouts share one board with offline edit replay; WSL 2, Podman and Kubernetes are not yet proven live.
- **Sandbox** ([Guide](https://align52.com/docs/#sandbox)): A sandboxed session gives an agent a copy of a Git project inside Docker that can reach nothing, only model providers or any public address, with flagged and refused changes shown in a diff before Keep or Discard. Align52 checks free space every second. Below 5 GiB it stops the sandbox and removes untracked files from its copy, largest first, to recover space. Review names each file removed.

## Install

- macOS (Apple silicon, macOS 13 or later): `curl -fsSL https://align52.com/install.sh | sh`
- Windows (x64), in an ordinary non-administrator PowerShell window: `irm https://align52.com/install.ps1 | iex`
- Linux: build from source, as described under Build, test and run.

Both install scripts check the download against the release's SHA-256 sums before they install.

## The three parts

| Folder | Responsibility |
| --- | --- |
| [`core/`](core/README.md) | The Rust service `align52` manages the project’s page index, content and edit journal, device records in SQLite, terminal processes, agent hooks, questions and results. The core serves one data folder on a private local socket (a named pipe on Windows) and keeps running when the windows close. |
| `ui/` | The workspace uses a Preact client written in TypeScript and built with Vite. The core owns project records. The window remembers local choices and recovers unsaved sketches from browser storage. The protocol types come from `core/proto/protocol.ts`, which the core generates. |
| [`host/`](host/README.md) | The Tauri v2 host provides the workspace window, waiting-terminal menu, voice capture and global shortcuts. The host bundles the core and the built workspace page, starts the core on demand and connects the workspace window to the core. |

The core is tested on Linux, macOS and Windows. The packaged host runs on the Mac and Windows 11. Linux source builds use a StatusNotifierItem. All three show waiting terminals in the menu bar or system tray.

## Build, test and run

The Mac build needs stable Rust, Node 22 and macOS 13 or later. Windows build instructions are in the host guide.

    # The core: format, lint, tests against the real service
    (cd core && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test --workspace)

    # The interface: types and tests
    (cd ui && npm ci && npm run check)

    # The app: builds the workspace page, the core and the host
    host/scripts/build.sh
    open "host/target/bundles.noindex/release/bundle/macos/Align52.app"      # or: host/scripts/build.sh --open

    # The host: format, lint and the status menu tests (after building the embedded workspace page and core)
    (cd host && cargo fmt --check && cargo clippy -- -D warnings && cargo test)

    # The headless browser the page checks use (once)
    npm ci && npx playwright install chromium

    # The workspace page on fixture records, with no app: one type scale in every state
    node scripts/type-check.cjs

    # The real app on a fixture agent, in a temporary data folder: PASS or FAIL per promise
    host/scripts/smoke.sh

`smoke.sh` runs the app in passive mode during its checks. The smoke suite needs a desktop session and expects zsh. CI runs verification on pull requests, pushes to `main` and `rebuild*` branches, and manual dispatch.

More, each described at the top of its file: `host/scripts/measure.sh` (idle cost, launch, typing delay), `core/scripts/measure.sh`, `core/scripts/live-agents.sh` (the real agents, on your own accounts; never part of CI), and under `scripts/` the page renderers `motion-pages.cjs` and `instrument-shots.cjs`.

## Where things are decided

- [docs/core-design.md](docs/core-design.md): the specification of the core and its protocol.
- [docs/rebuild-inventory.md](docs/rebuild-inventory.md): the historical inventory of Align52 1.2.
- [UI rules](docs/ui-rules.md) describe the current interface. The [Instrument designs](design/ui-directions/NOTES.md) and [motion lab](design/motion-lab/NOTES.md) document earlier design work.

## The public site

`site/` is the product page and a short guide at <https://align52.com/>, in the app's own look, published from `main` only. It opens with the letter in glass over the page's own board (`site/hero-e.js`) and hands over to that board: a wide window travels over it (`site/canvas.js`), a phone gets one window that changes (`site/phone.js`). Everything shown is made of the running window. After the app has changed, `ALIGN52_FIXTURE_CORE=<align52> sh scripts/render-page.sh` takes all of it again: it builds `ui/dist`, drives the window headless and writes its surfaces, and the style rules they match, to `site/canvas/` (`scripts/render-canvas.cjs`, wide and `--narrow`), turns the recorded sessions into its terminals (`scripts/render-casts.cjs`), photographs each stop and the board behind the glass (`scripts/render-stills.cjs`, `scripts/render-hero-e.cjs`), stamps the UI inputs (`scripts/render-site.cjs`) and assembles the site into `build/pages/` (`scripts/build-site.py`, which refuses anything incomplete or private). `sh scripts/render-page.sh start,sandbox,empty` takes only those surfaces: the New tab and the place switcher are in them. Review the scenes against the app before committing. `node scripts/verify-pages.cjs` and `node scripts/story-check.cjs` exercise the result, and `node scripts/frame-times.cjs` says how long its frames take. The installed app does not need Python.

## License

Align52 is source-available under Apache License 2.0 with the Commons Clause. Use, modification, and free redistribution are permitted under those terms. Selling Align52 or a service whose value comes substantially from Align52 requires separate permission. Third-party tools retain their own terms. [Full license](LICENSE)

The terminal's typefaces ship with the app under their own licences, in `ui/public/licenses/`.
