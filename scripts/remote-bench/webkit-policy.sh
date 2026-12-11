#!/bin/sh
set -eu
root=$(CDPATH='' cd "$(dirname "$0")/../.." && pwd)
cd "$root"
mkdir -p build
scratch=$(mktemp -d "$root/build/webkit-policy.XXXXXXXX")
trap 'rm -rf "$scratch"' EXIT
export RUSTUP_HOME="${RUSTUP_HOME:-$HOME/.rustup}" CARGO_HOME="${CARGO_HOME:-$HOME/.cargo}"
export HOME="$scratch" A52RT_WEBKIT_READER="$scratch/reader"
swiftc -module-cache-path "$scratch/modules" -o "$A52RT_WEBKIT_READER" scripts/remote-bench/preview-policy.swift
cargo test --locked --manifest-path host/Cargo.toml -- --exact targets::tests::detached_webkit_uses_the_authenticated_preview_and_only_its_origin --ignored
