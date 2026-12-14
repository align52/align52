# Shows question 1: which claude command writes a copy of the binary into the memory home, and whether DISABLE_AUTOUPDATER / DISABLE_UPDATES stops it.
A=/agents; D=/poc/bin/ptydrv; T=$1
mkdir -p "$HOME/.local/bin"; ln -s "$A/.local/share/claude/versions/"* "$HOME/.local/bin/claude"
export PATH="$HOME/.local/bin:$PATH"
sz() { echo "  home kB after $1: $(du -sk "$HOME" | cut -f1)"; }
echo "## $T env: $(env | grep -E 'DISABLE|CLAUDE' | tr '\n' ' ')"
$D /out/raw/$T-v.raw 30000 - -- claude --version >/dev/null; sz version
$D /out/raw/$T-a.raw 30000 - -- claude auth status --json >/dev/null; sz auth-status
$D /out/raw/$T-t.raw 12000 - -- claude ; sz interface
find "$HOME" -type f -size +1000k -exec ls -la {} + | sed "s|$HOME|~|"
$D /out/raw/$T-u.raw 60000 - -- claude update; tr -d '\r' < /out/raw/$T-u.raw | head; sz update
find "$HOME" -type f -size +1000k -exec ls -la {} + | sed "s|$HOME|~|"
find "$HOME" -type l -exec ls -la {} + | sed "s|$HOME|~|"
