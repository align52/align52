#!/bin/sh
# From the repository root, under an outer timeout. Refuse to reuse a fixture.
set -eu
unset ALIGN52_DATA ALIGN52_SOCKET ALIGN52_TOKEN ALIGN52_SHIMS ALIGN52_PAGES_EXE REPS
test -f core/Cargo.lock && test -f scripts/perf/peer.mjs || exit 1
test "$#" -eq 1 && test -d "$1" && test ! -L "$1" || exit 1
test ! -e .target && test ! -e output/perf || {
    echo 'Start with .target and output/perf absent. Save previous figures elsewhere first.' >&2
    exit 1
}
timeout 10 mkdir -p output/perf/board output/perf/results output/perf/deps
export TMPDIR="$PWD/output/perf/" CARGO_TARGET_DIR="$PWD/.target"
timeout 60 cp -R "$1" output/perf/board/
timeout 660 sh scripts/perf/build.sh
timeout 260 sh scripts/perf/units.sh
timeout 180 node scripts/perf/scale.mjs
timeout 90 node scripts/perf/controls.mjs

timeout 10 cp ui/package.json ui/package-lock.json output/perf/deps/
timeout 120 npm ci --prefix output/perf/deps --offline --no-audit --no-fund --ignore-scripts
timeout 90 node scripts/perf/web-build.mjs
# Discover the viewport before either replay. The edit test has its own board.
for scale in 1 3 10; do timeout 400 node scripts/perf/window.mjs "$scale"; done
timeout 250 node scripts/perf/window.mjs 1 --watch
timeout 350 node scripts/perf/isolated.mjs
timeout 120 node scripts/perf/shared.mjs
timeout 200 node scripts/perf/probes.mjs
timeout 120 node scripts/perf/units.mjs

for mode in '' --plain; do
    # Deliberately omit the empty flag on the metered pass.
    timeout 750 node scripts/perf/board.mjs $mode 10 1 3 history notes nobin versions bytes
    timeout 300 node scripts/perf/survey.mjs $mode empty kit db folders known import month
done
timeout 120 node scripts/perf/boot.mjs
timeout 480 node scripts/perf/idle.mjs
timeout 30 node scripts/perf/tables.mjs
