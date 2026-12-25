#!/bin/bash
# Keep the fixture binary and its project separate from an installed Align52.
set -euo pipefail
cd "$(dirname "$0")/.."
for key in ${!ALIGN52_@}; do unset "$key"; done
export CARGO_TARGET_DIR="$PWD/.target" CARGO_BUILD_JOBS=3 CARGO_PROFILE_DEV_DEBUG=0
case "$*" in
  '') unset SPEED_GIANT ;;
  --giant) export SPEED_GIANT=1 ;;
  *) echo "usage: $0 [--giant]" >&2; exit 2 ;;
esac
[[ $(uname -s) == Darwin ]] || { echo "The service I/O meter requires macOS." >&2; exit 2; }
exec cargo test --manifest-path core/Cargo.toml --locked --test speed_proof -- --nocapture
