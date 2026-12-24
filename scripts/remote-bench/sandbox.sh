#!/bin/sh
# Headless Docker proof runner for Package R6 (Agent-Sandbox).
# Ensures all test containers, networks and temp images use the `a52rt-sb-`
# prefix, runs with a throwaway HOME and unset ALIGN52_DATA/ALIGN52_SOCKET,
# and tears down every resource on exit.
set -eu

root=$(CDPATH='' cd "$(dirname "$0")/../.." && pwd)
unset ALIGN52_DATA ALIGN52_SOCKET ALIGN52_TOKEN ALIGN52_SHIMS ALIGN52_PAGES_EXE

export RUSTUP_HOME="${RUSTUP_HOME:-$HOME/.rustup}"
export CARGO_HOME="${CARGO_HOME:-$HOME/.cargo}"
if [ -z "${DOCKER_HOST:-}" ]; then
    DOCKER_HOST=$(docker context inspect --format '{{.Endpoints.docker.Host}}' 2>/dev/null || true)
    export DOCKER_HOST
fi
export A52RT_SANDBOX_PREFIX="a52rt-sb-$$-"
export A52RT_ARTIFACTS="${A52RT_ARTIFACTS:-$root/build/remote-linux}"
export A52RT_FIXTURE_ARTIFACTS="${A52RT_FIXTURE_ARTIFACTS:-$root/build/remote-linux-fixtures}"

scratch=$(mktemp -d)
pulled=""
disk_mount=""
cleanup() {
    for c in $(docker ps -aq --filter "name=^${A52RT_SANDBOX_PREFIX}" 2>/dev/null || true); do
        docker rm -f "$c" >/dev/null 2>&1 || true
    done
    for n in $(docker network ls -q --filter "name=^${A52RT_SANDBOX_PREFIX}" 2>/dev/null || true); do
        docker network rm "$n" >/dev/null 2>&1 || true
    done
    for img in $(docker images --format '{{.Repository}}:{{.Tag}}' "${A52RT_SANDBOX_PREFIX}*" 2>/dev/null || true); do
        docker rmi "$img" >/dev/null 2>&1 || true
    done
    for img in $pulled; do docker rmi "$img" >/dev/null 2>&1 || true; done
    if [ -n "$disk_mount" ]; then hdiutil detach "$disk_mount" || return 1; fi
    rm -rf "$scratch"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

# Only remove upstream tags this invocation had to pull.
for image in rust:bookworm alpine:latest debian:bookworm node:22-alpine rust:1-alpine golang:1-alpine; do
    if ! docker image inspect "$image" >/dev/null 2>&1; then
        pulled="$image $pulled"
        docker pull "$image"
    fi
done
docker tag node:22-alpine "${A52RT_SANDBOX_PREFIX}node:proof"
docker tag rust:1-alpine "${A52RT_SANDBOX_PREFIX}rust:proof"
docker tag golang:1-alpine "${A52RT_SANDBOX_PREFIX}go:proof"

# Reused bench outputs must carry this checkout's code.
ALIGN52_BUILD=${ALIGN52_BUILD:-$(node "$root/host/scripts/core-build.cjs")}
export ALIGN52_BUILD
matches_build() {
    [ -f "$1/manifest.json" ] && node -e '
        const fs = require("node:fs");
        process.exit(JSON.parse(fs.readFileSync(process.argv[1])).build === process.argv[2] ? 0 : 1);
    ' "$1/manifest.json" "$2"
}
if ! matches_build "$A52RT_ARTIFACTS" "$ALIGN52_BUILD"; then
    "$root/scripts/build-linux-core.sh" "$A52RT_ARTIFACTS"
fi
if ! matches_build "$A52RT_FIXTURE_ARTIFACTS" "0.0.1+${ALIGN52_BUILD#*+}.fixtures"; then
    A52RT_FIXTURE_BUILD=1 "$root/scripts/build-linux-core.sh" "$A52RT_FIXTURE_ARTIFACTS"
fi

"$root/scripts/remote-bench/git-submodule-boundary.sh"
cd "$root/core"
# 1. Non-Docker settings & unit tests.
HOME="$scratch" cargo test --locked --test sandbox -- --nocapture
# Give the disk-recovery proof a privately capped volume. Its one allocation
# can only reduce free space inside this test image.
if [ "$(uname -s)" = Darwin ]; then
    # Leave the laptop's own floor intact even if the image fills entirely.
    if [ "$(df -Pk "$scratch" | awk 'END {print $4}')" -lt 11010048 ]; then
        echo "The 5.5 GiB test volume needs 10.5 GiB free on its backing disk." >&2
        exit 1
    fi
    hdiutil create -quiet -size 5632m -fs APFS -type SPARSE -volname a52rt-floor "$scratch/floor"
    mkdir "$scratch/volume"
    hdiutil attach -quiet -nobrowse -noautoopen -mountpoint "$scratch/volume" "$scratch/floor.sparseimage"
    disk_mount="$scratch/volume"
    export A52RT_DISK_BENCH_VOLUME="$disk_mount"
fi
# 2. Live Docker proofs on Alpine and Debian (serialized so Docker inspections do not race).
HOME="$scratch" cargo test --locked --test sandbox -- --ignored --test-threads=1 --nocapture
