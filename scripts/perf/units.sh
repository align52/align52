#!/bin/sh
set -eu
unset ALIGN52_DATA ALIGN52_SOCKET ALIGN52_TOKEN ALIGN52_SHIMS ALIGN52_PAGES_EXE
export CARGO_TARGET_DIR="$PWD/.target" TMPDIR="$PWD/output/perf/"
mkdir -p output/perf/unit-src/src
cp scripts/perf/units.rs output/perf/unit-src/src/main.rs
cp core/Cargo.lock output/perf/unit-src/
cat >output/perf/unit-src/Cargo.toml <<'TOML'
[package]
name = "units"
version = "0.1.0"
edition = "2024"
[dependencies]
align52-proto = {path="../../../core/proto"}
libc = "0.2"
serde_json = {version="1",features=["raw_value"]}
[profile.release]
panic="abort"
strip=true
lto="fat"
codegen-units=1
TOML
timeout 240 cargo build --manifest-path output/perf/unit-src/Cargo.toml --release --offline -j 4
cp .target/release/units output/perf/units
