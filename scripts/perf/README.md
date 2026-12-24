# Measuring harnesses

Two harnesses live here: the core's side and the window's side. Each section below is that harness's own guide.

---

# Measure the local core and the Project tab

Run at the worktree root on Apple Silicon macOS. This harness uses an isolated release process, the checked-out page components in headless Playwright and a separate Rust executable for individual host operations. None of the counters or hooks are compiled into the product.

## Requirements

Use Node 22.22 or later with native TypeScript stripping, a Homebrew Node header directory at /opt/homebrew/include/node, GNU timeout, the macOS command line tools and Rust with the locked dependencies available offline. The root package's Playwright must resolve from this directory. Chromium headless shell, WebKit and the UI npm cache must already be installed. The core needs permission to bind a private Unix socket. Use a short worktree path for the macOS socket length limit.

Start with a clean .target and output/perf location. To keep results from an earlier, fully cleaned run, first move output/perf to a new name. The harness refuses to overwrite an existing run. Supply the **.align52 directory itself**, without a trailing slash, as the sole argument.

```sh
unset ALIGN52_DATA ALIGN52_SOCKET ALIGN52_TOKEN ALIGN52_SHIMS ALIGN52_PAGES_EXE
timeout 5400 sh scripts/perf/run.sh /absolute/path/to/project/.align52
```

The exact individual steps and their deadlines are in [run.sh](run.sh). To regenerate the tables from saved JSON alone, run the following at the worktree root.

```sh
unset ALIGN52_DATA ALIGN52_SOCKET ALIGN52_TOKEN ALIGN52_SHIMS ALIGN52_PAGES_EXE
timeout 30 node scripts/perf/tables.mjs
```

## Interpretation

- Scripts use a real page peer over a local socket. The core gets a new environment with a private HOME and a system-only PATH. ALIGN52_REMOTE_SERVICE disables automatic price downloads and changes the available local integrations. It does not go through a remote host. The generated month is the previous complete UTC calendar month.
- scale and controls copy a specific HTML board shape, with inert body suffixes for distinct blob digests. The scaling model duplicates page metadata, drafts, content and record histories. Shared project configuration stays fixed. The sample is the shortest mounted primary spanning multiple chunks. The replay verifies the companion manifest, viewport request count and total source bytes. Revisit these checks for new board forms or a changed protocol.
- window builds the actual components in a staged copy, intercepts the bridge and relays page calls to the child. Browsers receive only local resources and the process replies. Only counts and timings survive the trace. The window timing includes the test transport and animation-frame settling.
- isolated, shared, board, probes, survey and boot measure RPCs with and without the file meter. Plain files supply times. The sampler reads the child’s user and system counters, while the dyld meter counts successful opens, logical reads and writes by file class and time in exclusive directory locks. Browser observations and the seven idle minutes use the meter throughout. The Rust units measure operations extracted from the transport with allocation counters, without a WebView or a running Tauri host.
- Under output/perf/results, tables.md is the main comparison. Each summary.json metric is [median, minimum, maximum]. Raw JSON retains per-sample class totals, load averages and overlapping phases. Missing classes in an I/O map mean zero observations. Plain series have no file meter. Some phase boundaries intentionally include competing calls. Never add cumulative rows together.
- Treat **all** scratch data as private, including copied projects, traces in memory, generated logs, home directories, sockets and databases. Keep only the aggregate files in output/perf/results. After the run remove the generated .target and scratch files by their explicit full paths. Never commit any output or copy project text into reports.

---

# Align52 window measurements

Use a disposable macOS checkout. The driver needs Rust, Node 22, both npm lockfile caches, the Cargo cache, and the repository's Playwright Chromium and WebKit binaries already installed. No GUI, agent or installed application is needed. The private source is local to this machine. Only the initial recursive copy references it. No result or private input belongs in version control.

## Full run

From the worktree root on the measurement machine, with no existing `.target` or `output/perf/board*` entries, run

```sh
unset ALIGN52_DATA ALIGN52_SOCKET ALIGN52_TOKEN ALIGN52_SHIMS ALIGN52_PAGES_EXE
perl -e 'alarm 4800; exec @ARGV' node scripts/perf/bench.cjs
```

This moves earlier results into a dated sibling, copies the source with `cp -R`, makes a second project and multiplied boards, builds the release fixture core into `.target`, compiles a macOS counter library for that child only, installs dependencies offline with npm ci, and builds the production window. A separate hidden source map build must match the served JS. The harness imports Preact's existing options object in its private HTML copy. The source bundle is unchanged. Check the symbol lookup in run.cjs if Preact or the bundler changes.

The loopback relay accepts a single page with an ephemeral origin and token. It sends a core hello, forwards bytes between the page and the private Unix socket, and stubs the native host commands. Never run this with an installed core or a live profile. The terminal runs a fixed, bounded Perl writer. Session changes enter through the production frame decoder using synthetic records. Each trial starts a fresh browser, core, home and data directory. Every process has a timeout. The WebKit backend has no CPU throttling command. Only Chromium uses CDP and records thread CPU, paint, layout, heap, long task and decode events.

The driver rotates the three configurations across seven runs, then measures separate cold loads with image and delivery probes. It discards trace arguments and writes anonymous counts, timing, sizes, dimensions and per-window request ordinals. Copied records, browser state, private core data and staging files remain under the board-prefixed paths until cleanup. Keep the results local.

## Resume and inspect

In the same checkout with the same input and build, the driver skips complete trial JSON files. After an interrupted main run use

```sh
unset ALIGN52_DATA ALIGN52_SOCKET ALIGN52_TOKEN ALIGN52_SHIMS ALIGN52_PAGES_EXE
RUNS=7 TEN=1 ENGINES=c1,w1,c4 perl -e 'alarm 1750; exec @ARGV' node scripts/perf/run.cjs
perl -e 'alarm 1300; exec @ARGV' node scripts/perf/bench.cjs --controls-only
```

After cleanup the saved results alone suffice for verification and table generation

```sh
unset ALIGN52_DATA ALIGN52_SOCKET ALIGN52_TOKEN ALIGN52_SHIMS ALIGN52_PAGES_EXE
RUNS=7 TEN=1 CONTROLS=1 SETTLE=1 perl -e 'alarm 30; exec @ARGV' node scripts/perf/check.cjs
perl -e 'alarm 30; exec @ARGV' node scripts/perf/tables.cjs
```

Read `output/perf/results/measurements.md`, `phases.md`, `renders.md`, `gestures.md`, `wire.md`, `requests.csv`, `survey.md`, `evidence.md`, `controls.md`, `settled.md` and `medians.json`. The qualitative report is written separately. Use the same input counts, browser versions, zoom, throttle and fixture before comparing repairs. A busy host affects elapsed time and can change which async callbacks share a render.

## Cleanup

After the driver has exited, remove only its build and private staging paths. Write this checkout's full path in place of `/path/to/checkout`; the names below it are the standard driver's. Keep `output/perf/results/`.

```sh
unset ALIGN52_DATA ALIGN52_SOCKET ALIGN52_TOKEN ALIGN52_SHIMS ALIGN52_PAGES_EXE
perl -e 'alarm 180; exec @ARGV' /bin/rm -rf \
  /path/to/checkout/.target \
  /path/to/checkout/output/perf/board \
  /path/to/checkout/output/perf/boardB \
  /path/to/checkout/output/perf/board3 \
  /path/to/checkout/output/perf/board10 \
  /path/to/checkout/output/perf/boardBrowser \
  /path/to/checkout/output/perf/boardRuns \
  /path/to/checkout/output/perf/board-map \
  /path/to/checkout/output/perf/board-dist
```

## Page transfers

Run the following checks after the 1× fixtures, native counters, staged page and viewport ordinals exist. Keep the same original copy for both builds. For the eight-still comparison, set `EXTRA_TILE` to a comma-separated list of additional real tile ordinals when fewer than eight mounted. Leave it unset for eight. The supplementary replay never changes the saved viewport.

```sh
unset ALIGN52_DATA ALIGN52_SOCKET ALIGN52_TOKEN ALIGN52_SHIMS ALIGN52_PAGES_EXE
export CARGO_TARGET_DIR="$PWD/.target"
timeout 90 node scripts/perf/transfer.mjs
timeout 180 node scripts/perf/window.mjs 1 --delivery-check
timeout 130 node scripts/perf/shared.mjs
timeout 90 node scripts/page-transfer-check.cjs --chromium
timeout 90 node scripts/page-transfer-check.cjs --webkit
```

The transfer probe uses a separate copy for the in-flight rewrite and compares the owner response byte for byte. It saves counts only. The delivery check drives the actual window reader with the tag and raw channel frames. Its Playwright binding uses base64 outside the measured path. Counts start at the incoming ArrayBuffer. It holds packets after one body frame for the viewport and tab cancellation checks. The core units row `pageFrame` isolates encoding into a reusable queue.

For pictures, prepare the normal and hidden-map builds as above. The before build goes in `output/perf/boardBase/ui/dist` with its corresponding maps in `output/perf/board-map-before`. Leave the changed build’s maps in `output/perf/board-map`. Run at the worktree root with the window fixture and both browser engines installed.

```sh
unset ALIGN52_DATA ALIGN52_SOCKET ALIGN52_TOKEN ALIGN52_SHIMS ALIGN52_PAGES_EXE
export CARGO_TARGET_DIR="$PWD/.target"
timeout 180 env BASELINE_UI=1 TRANSFER=before DIAG=settle ENGINES=c1,w1 RUNS=1 node scripts/perf/run.cjs
timeout 510 env TRANSFER=after DIAG=settle ENGINES=c1,w1 RUNS=7 node scripts/perf/run.cjs
timeout 510 env TRANSFER=tagged TAGGED=1 DIAG=settle ENGINES=c1,w1 RUNS=7 node scripts/perf/run.cjs
timeout 30 node scripts/perf/pixels.cjs
```

The local and tagged runs record the same cold, select and open rows. The pixel check compares all four channels without a tolerance. Pictures and board-prefixed scratch paths are private. Include the extra transfer copies and per-run peer folders in cleanup.

### Checking the combined changes

For a single checkout, run the two scaling tools in separate stages. After the window scale step, move its multiplied copies from `board3` and `board10` to `boardW3` and `boardW10` inside `output/perf/`. The core scale step can then use the original names. The window driver selects the W copies when present. Keep the short names for the file counter. Use the same input copy for both steps.

Run these additional controls after discovering the viewport with `window.mjs`, before removing the copies. Each command runs at the repository root with the five environment variables unset as above.

```sh
timeout 340 node scripts/perf/canvas.mjs
timeout 220 node scripts/perf/fixed.mjs
timeout 190 node scripts/perf/window.mjs 1 --delivery-check
```

The first checks the initial index, warm list, delivery of a change and replacement of a parked canvas subscription by a priced list. The second keeps the addresses and source size fixed for all three scales. To replay a prior viewport, preserve the earlier numeric `boardLayout1` as `boardOriginalLayout` and set `ORIGINAL_VIEW=1`. The delivery check expects eight stills. If fewer mounted, pass the extra ordinals as in the transfer control. The check counts requests and stream closes separately for each cancellation case, once locally and once with the host tag per browser.

For independent release builds, the peer driver accepts `PERF_PRODUCTION=1` for `output/perf/production` and both drivers accept `PERF_FIXTURE=1` for `output/perf/fixture-release`. Both default to the regular release binary. A separate `PILOT=1 SAMPLE_JS=1` run samples Chromium at 100 µs intervals and keeps only source positions and counts. Use unsampled runs for timings. A `BASELINE_UI=1` diagnostic writes separate previous-build results.
