set -eu
umask 077
export LC_ALL=C
build=$1
case $build in ''|.*|*[!a-zA-Z0-9._+-]*) exit 64;; esac
case $HOME in /*) ;; *) exit 64;; esac
os=$(uname -s)
arch=$(uname -m)
[ "$os" = Linux ]
case $arch in
    x86_64) digest=$2 ;;
    aarch64) digest=$3 ;;
    *) exit 69 ;;
esac
case $digest in *[!0-9a-f]*) exit 64;; esac
[ "${#digest}" -eq 64 ]
data="$HOME/.local/share/align52"
dir="$data/bin/$build"
mkdir -p "$dir"
dir=$(CDPATH= cd -P "$dir" && pwd -P)
case $dir in /tmp|/tmp/*|/private/tmp|/private/tmp/*) exit 77;; esac
binary="$dir/align52"
matches() {
    sum=$(sha256sum < "$1") && [ "${sum%% *}" = "$digest" ]
}
# Keep the inode a running proxy uses to start serve addressable even when
# two transports publish the same build at once. The public name is atomic.
image="$dir/$digest/align52"
if ! { [ -x "$image" ] && matches "$image" && [ "$(readlink "$binary")" = "$digest/align52" ]; }; then
    work=$(mktemp -d "$dir/.push.XXXXXXXX")
    trap 'rm -rf "$work"' EXIT
    trap 'exit 1' HUP INT TERM
    if [ -f "$binary" ] && matches "$binary"; then
        cp "$binary" "$work/align52"
    else
        printf 'A52 NEED linux %s gz=1\n' "$arch"
        # dd consumes precisely the prefix, even when the pipe fragments it.
        set -- $(dd bs=1 count=8 2>/dev/null | od -An -tu1)
        [ "$#" -eq 8 ]
        [ "$1$2$3$4" = 0000 ] && [ "$5" -le 4 ] || exit 65
        size=$(( (($5 * 256 + $6) * 256 + $7) * 256 + $8 ))
        [ "$size" -gt 0 ] && [ "$size" -le 67108864 ] || exit 65
        head -c "$size" > "$work/upload.gz"
        [ "$(wc -c < "$work/upload.gz")" -eq "$size" ]
        (ulimit -f 131072 && gzip -dc "$work/upload.gz") > "$work/align52"
    fi
    matches "$work/align52"
    chmod 755 "$work/align52"
    mkdir -p "$dir/$digest"
    if ! ln "$work/align52" "$image" 2>/dev/null; then
        # A concurrent, successful publication wins. Repair a damaged cache.
        if ! { [ -x "$image" ] && matches "$image"; }; then
            mv -f "$work/align52" "$image"
        fi
    fi
    ln -s "$digest/align52" "$work/current"
    mv -f "$work/current" "$binary"
    rm -rf "$work"
    trap - EXIT HUP INT TERM
fi
# Publish a shell entry point without replacing an existing user command.
# On read-only sandboxes $HOME/.local/bin may not be writable; align52 stays reachable via PATH.
if mkdir -p "$HOME/.local/bin" 2>/dev/null; then
    if [ ! -e "$HOME/.local/bin/align52" ] && [ ! -L "$HOME/.local/bin/align52" ]; then
        ln -s "$image" "$HOME/.local/bin/align52" 2>/dev/null || true
    fi
fi
printf 'A52 READY\n'
exec "$image" proxy --data "$data" --mux
