# Shows question 1: in a sandbox-flagged container with the agents volume read-only at $1, does claude start by its usual name ($2 = tag for output files).
A="$1"; TAG="$2"; D=/poc/bin/ptydrv
mkdir -p "$HOME/.local/bin"; ln -s "$A/.local/share/claude/versions/"* "$HOME/.local/bin/claude"
export PATH="$HOME/.local/bin:$PATH"
echo "## $TAG uid=$(id -u):$(id -g) home=$HOME agents=$A libc=$(ls /lib/ld-musl-x86_64.so.1 2>/dev/null || echo glibc)"
echo "which: $(command -v claude)"
touch "$A/x" 2>&1 | sed 's/^/volume-write: /'
echo "- version";      $D /out/raw/$TAG-version.raw 30000 - -- claude --version; tr -d '\r' < /out/raw/$TAG-version.raw | head -5
echo "- auth status";  $D /out/raw/$TAG-auth.raw 30000 - -- claude auth status --json; tr -d '\r' < /out/raw/$TAG-auth.raw | head -12
[ "${3:-}" = update ] && { echo "- update"; $D /out/raw/$TAG-update.raw 60000 - -- claude update; tr -d "\r" < /out/raw/$TAG-update.raw | head -20; }
echo "- interface 15 s"; $D /out/raw/$TAG-tui.raw 15000 - -- claude
echo "- home after"; find "$HOME" -mindepth 1 -maxdepth 3 | sed "s|$HOME|~|" | sort | head -40; du -sk "$HOME" | sed 's/^/kB /'
