#!/bin/sh
set -eu
unset ALIGN52_DATA ALIGN52_SOCKET ALIGN52_TOKEN ALIGN52_SHIMS ALIGN52_PAGES_EXE
mkdir -p output/perf/results
export TMPDIR="$PWD/output/perf/" CARGO_TARGET_DIR="$PWD/.target"
timeout 30 cc -O2 -dynamiclib scripts/perf/meter.c -o output/perf/locks.dylib
timeout 30 cc -O2 -DSAMPLER -I/opt/homebrew/include/node -bundle -undefined dynamic_lookup scripts/perf/meter.c -o output/perf/cpu.node
timeout 30 cc -O2 scripts/perf/pty.c -o output/perf/pty
timeout 600 cargo build --manifest-path core/Cargo.toml --release --locked --offline -j 5
