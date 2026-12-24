#!/bin/sh
# Run after build-linux-core.sh. This never borrows a running dev container.
set -eu
unset ALIGN52_DATA ALIGN52_SOCKET ALIGN52_TOKEN ALIGN52_SHIMS ALIGN52_PAGES_EXE
here=$(CDPATH='' cd "$(dirname "$0")" && pwd)
root=$(CDPATH='' cd "$here/../.." && pwd)
export A52RT_ARTIFACTS=${1:-"$root/build/remote-linux"}
test -r "$A52RT_ARTIFACTS/manifest.json"
node "$here/check-resources.cjs" "$A52RT_ARTIFACTS"
mkdir -p "$root/build"
A52RT_FIXTURE_ARTIFACTS=$(mktemp -d "$root/build/.remote-fixture.XXXXXXXX")
export A52RT_FIXTURE_ARTIFACTS
trap 'rm -rf "$A52RT_FIXTURE_ARTIFACTS"' EXIT
trap 'exit 1' HUP INT TERM
A52RT_FIXTURE_BUILD=1 "$root/scripts/build-linux-core.sh" "$A52RT_FIXTURE_ARTIFACTS"
result="$A52RT_FIXTURE_ARTIFACTS/test-build.json"
"$here/cargo-check.sh" test -p align52-core --test remote_proxy --no-run --message-format json-render-diagnostics > "$result"
test_exe=$(python3 - "$result" <<'PY'
import json, sys
for line in open(sys.argv[1]):
    msg = json.loads(line)
    if msg.get("executable") and msg["target"]["name"] == "remote_proxy":
        print(msg["executable"])
PY
)
test -x "$test_exe"
"$here/bench.py" run python3 "$here/linux.py" "$test_exe"
