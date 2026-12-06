<h1><img src="assets/brand/readme-ident.gif" width="600" alt="Align52"></h1>

Align52 puts a board of pages beside your project's terminals. Agents can show a draft, link it to another page and mark a page or a piece as built. Open a tile to see the page. Zoom out to see the areas and their connections.

Use Write or Draw to add your own page. Select a page or point at one of its pieces to give its address to a terminal. Send to agent submits the address and your words to the terminal you choose. Statistics shows project usage and the limits agents report.

- [User guide](site/docs/index.html)
- [Pages and project storage](docs/build/pages-contract.md)
- [Host and distribution](host/README.md)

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

More, each described at the top of its file: `host/scripts/measure.sh` (idle cost, launch, typing delay), `core/scripts/measure.sh`, `core/scripts/live-agents.sh` (the real agents, on your own accounts; never part of CI), and under `scripts/` the page renderers `motion-pages.cjs`, `instrument-shots.cjs`, and `motion-fidelity.cjs`.

## Where things are decided

- [docs/core-design.md](docs/core-design.md): the specification of the core and its protocol.
- [docs/rebuild-inventory.md](docs/rebuild-inventory.md): the historical inventory of Align52 1.2.
- [UI rules](docs/ui-rules.md) describe the current interface. The [Instrument designs](design/ui-directions/NOTES.md) and [motion lab](design/motion-lab/NOTES.md) document earlier design work.

## The public site

`site/` is the product page and a short guide at <https://align52.com/>, in the app's own look, published from `main` only. The checked-in assets under `site/app/` include the workspace pictures and the token file, all made by `node scripts/render-site.cjs` on a Mac after `(cd ui && npm run build)`. `python3 scripts/build-site.py` assembles the site into `build/pages/` and refuses anything incomplete or private, and `node scripts/verify-pages.cjs` exercises the result. The installed app does not need Python.

## License

Align52 is source-available under Apache License 2.0 with the Commons Clause. Use, modification, and free redistribution are permitted under those terms. Selling Align52 or a service whose value comes substantially from Align52 requires separate permission. Third-party tools retain their own terms. [Full license](LICENSE)

The terminal's typefaces ship with the app under their own licences, in `ui/public/licenses/`.
