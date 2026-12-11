#!/bin/sh
# On Linux install rustup, Zig, binutils, Python 3, gzip and Node first. On macOS Docker
# supplies the compilers. Only the gzip files and manifest go into the app.
set -eu
root=$(CDPATH='' cd "$(dirname "$0")/.." && pwd)
out=${1:-"$root/build/remote-linux"}
mkdir -p "$out"
out=$(CDPATH='' cd "$out" && pwd)
if [ -z "${ALIGN52_BUILD:-}" ]; then
    ALIGN52_BUILD=$(node "$root/host/scripts/core-build.cjs")
fi
export ALIGN52_BUILD
if [ "$(uname -s)" = Darwin ]; then
    name="a52rt-build-$$"
    # Cargo observes /src in every container. Keep its artifacts per checkout
    # so another checkout can never replace an ELF between build and export.
    checkout=$(printf '%s' "$root" | shasum -a 256 | cut -d' ' -f1)
    cache=/var/cache/a52rt-cargo
    trap 'docker rm -f "$name" >/dev/null 2>&1 || :' EXIT
    trap 'exit 1' HUP INT TERM
    docker run --rm --name "$name" -e ALIGN52_BUILD -e "A52RT_TARGET=$cache/checkouts/$checkout" -e A52RT_FIXTURE_BUILD \
        -e CARGO_HOME="$cache/cargo-home" \
        -v "a52rt-cargo:$cache" -v "$root:/src:ro" -v "$out:/export" \
        rust:bookworm sh -ec '
            cache=/var/cache/a52rt-cargo/zig-0.14.1
            if [ ! -f "$cache/.complete" ]; then
                mkdir -p "$cache"
                arch=$(uname -m)
                uri="https://ziglang.org/download/0.14.1/zig-$arch-linux-0.14.1.tar.xz"
                curl --retry 2 -fsSL "$uri" -o "$cache/archive"
                digest=$(curl -fsSL https://ziglang.org/download/index.json | python3 -c "import json,sys; print(json.load(sys.stdin)[\"0.14.1\"][sys.argv[1]][\"shasum\"])" "$arch-linux")
                echo "$digest  $cache/archive" | sha256sum -c -
                tar xJf "$cache/archive" -C "$cache" --strip-components=1
                "$cache/zig" version
                rm "$cache/archive"
                touch "$cache/.complete"
            fi
            export PATH="$cache:$PATH" ZIG_GLOBAL_CACHE_DIR=/var/cache/a52rt-cargo/zig-cache
            exec /src/scripts/build-linux-core.sh /export
        '
    exit
fi
[ "$(uname -s)" = Linux ]
export CARGO_TARGET_DIR="${A52RT_TARGET:-$root/core/target}"
command -v readelf >/dev/null
command -v zig >/dev/null || { echo 'Install Zig for the two musl C targets.' >&2; exit 1; }
scratch=$(mktemp -d "$out/.build.XXXXXXXX")
trap 'rm -rf "$scratch"' EXIT
trap 'exit 1' HUP INT TERM
rustup target add x86_64-unknown-linux-musl aarch64-unknown-linux-musl
arches="aarch64 x86_64"
set --
if [ "${A52RT_FIXTURE_BUILD:-}" = 1 ]; then
    arches=$(uname -m)
    ALIGN52_BUILD="0.0.1+${ALIGN52_BUILD#*+}.fixtures"
    set -- --features fixtures
fi
for arch in $arches; do
    triple="$arch-unknown-linux-musl"
    # Bundled SQLite and the other native dependencies need target C headers.
    # Rust's self-contained musl target supplies libc and startup objects.
    compiler="$CARGO_TARGET_DIR/cc-$triple"
    mkdir -p "$CARGO_TARGET_DIR"
    cat > "$compiler" <<EOF
#!/bin/bash
args=()
for arg in "\$@"; do
    [[ "\$arg" = --target=$triple ]] || args+=("\$arg")
done
exec zig cc -target $arch-linux-musl "\${args[@]}"
EOF
    chmod 755 "$compiler"
    env "CC_$triple=$compiler" "AR_$triple=ar" RUSTFLAGS="-Clinker=rust-lld -Clinker-flavor=ld.lld" \
        cargo build "$@" --locked --release --manifest-path "$root/core/Cargo.toml" \
        --bin align52 --target "$triple"
    binary="align52-$triple"
    cp "$CARGO_TARGET_DIR/$triple/release/align52" "$scratch/$binary"
    readelf -lW "$scratch/$binary" > "$scratch/headers"
    readelf -dW "$scratch/$binary" >> "$scratch/headers"
    if grep -Eq 'INTERP|NEEDED' "$scratch/headers"; then
        echo "$triple has a dynamic loader or library" >&2
        exit 1
    fi
    gzip -n -9 -c "$scratch/$binary" > "$scratch/$binary.gz"
done
python3 - "$scratch" "$ALIGN52_BUILD" <<'PY'
import hashlib, json, pathlib, sys
folder = pathlib.Path(sys.argv[1])
def describe(file):
    return dict(file=file.name, size=file.stat().st_size,
                sha256=hashlib.sha256(file.read_bytes()).hexdigest())
targets = {}
for file in sorted(folder.glob('align52-*-musl')):
    targets[file.name.removeprefix('align52-')] = dict(binary=describe(file), gzip=describe(file.with_suffix('.gz')))
(folder / 'manifest.json').write_text(json.dumps(dict(v=1, build=sys.argv[2], targets=targets), indent=2) + '\n')
PY
mv "$scratch"/align52-* "$out/"
mv "$scratch/manifest.json" "$out/"
cat "$out/manifest.json"
