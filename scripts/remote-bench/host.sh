#!/bin/bash
# Run the host binary and its Rust tests from THIS checkout inside the R0 bench.
set -euo pipefail
unset ALIGN52_DATA ALIGN52_SOCKET ALIGN52_TOKEN ALIGN52_SHIMS ALIGN52_PAGES_EXE
root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"
export A52RT_ARTIFACTS="$root/build/remote-linux"
export A52RT_HOST_APP="$root/host/target/debug/align52-app"
node -e 'const fs=require("node:fs"), cp=require("node:child_process"); const build=cp.execFileSync(process.execPath,["host/scripts/core-build.cjs"],{encoding:"utf8"}); if(JSON.parse(fs.readFileSync(process.env.A52RT_ARTIFACTS+"/manifest.json")).build!==build) throw Error("Rebuild this checkout with scripts/build-linux-core.sh.");'
cargo build --manifest-path host/Cargo.toml --locked
test_bin=$(cargo test --manifest-path host/Cargo.toml --locked --no-run --message-format=json | python3 -c 'import json,sys; print(next(m["executable"] for m in map(json.loads,sys.stdin) if m.get("executable") and m["profile"]["test"]))')
exec scripts/remote-bench/bench.py run python3 scripts/remote-bench/host.py "$test_bin"
