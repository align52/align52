# Shows question 1 for Codex and OpenCode: version, sign-in status and a 15 s interface start from the read-only volume at $1 ($2 = tag).
A="$1"; TAG="$2"; D=/poc/bin/ptydrv
mkdir -p "$HOME/.local/bin" "$HOME/.opencode"
ln -s "$A"/.codex/packages/standalone/releases/*/bin/codex "$HOME/.local/bin/codex"
ln -s "$A/.opencode/bin" "$HOME/.opencode/bin"
export PATH="$HOME/.local/bin:$HOME/.opencode/bin:$PATH"
echo "## $TAG uid=$(id -u) agents=$A libc=$(ls /lib/ld-musl-x86_64.so.1 2>/dev/null || echo glibc)"
r() { n=$1; ms=$2; shift 2; echo "- $*: $($D /out/raw/$TAG-$n.raw $ms - -- "$@")"; tr -d '\r' < /out/raw/$TAG-$n.raw | head -${LINES_MAX:-8} | cut -c1-300; }
r codex-version 20000 codex --version
r codex-status 20000 codex login status
LINES_MAX=0 r codex-tui 15000 codex
r opencode-version 30000 opencode --version
r opencode-status 30000 opencode auth list
LINES_MAX=0 r opencode-tui 20000 opencode
echo "- home after"; find "$HOME" -mindepth 1 -maxdepth 4 | sed "s|$HOME|~|" | sort | head -60; du -sk "$HOME" | sed 's/^/kB /'
