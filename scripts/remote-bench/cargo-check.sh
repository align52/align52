#!/bin/sh
# Use a private test home while rustup and cargo still find the installed tools.
set -eu
unset ALIGN52_DATA ALIGN52_SOCKET ALIGN52_TOKEN ALIGN52_SHIMS ALIGN52_PAGES_EXE
root=$(CDPATH='' cd "$(dirname "$0")/../.." && pwd)
export CARGO_TARGET_DIR="$root/core/target"
# Each checkout builds in its own folder; the wrapper still gives workspace crates a checkout-specific fingerprint.
export RUSTC_WORKSPACE_WRAPPER="$root/scripts/ci-rustc.sh"
export RUSTUP_HOME="${RUSTUP_HOME:-$HOME/.rustup}" CARGO_HOME="${CARGO_HOME:-$HOME/.cargo}"
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
trap 'exit 1' HUP INT TERM
cd "$root/core"
HOME="$scratch" cargo "$@"
