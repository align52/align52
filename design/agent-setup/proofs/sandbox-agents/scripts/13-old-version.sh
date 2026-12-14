# Shows question 1: an older Claude Code on a read-only volume, left running 150 s: does it try to update itself, where does it write, what does it say ($1 = tag).
T=$1; D=/poc/bin/ptydrv
mkdir -p "$HOME/.local/bin"; ln -s /agents/.local/share/claude/versions/* "$HOME/.local/bin/claude"; export PATH="$HOME/.local/bin:$PATH"
cp /poc/seeds/onboarded-trust.json "$HOME/.claude.json"
echo "## $T $(claude --version) env: $(env | grep -E '^DISABLE' | tr '\n' ' ')"
echo "interface 150 s: $($D /out/raw/$T-tui.raw 150000 - -- claude)"
echo "home kB after: $(du -sk "$HOME" | cut -f1)"; find "$HOME" -type f -size +5000k -exec ls -la {} + | sed "s|$HOME|~|"; ls -la "$HOME/.local/bin/" "$HOME/.local/share/claude/versions" 2>&1 | sed "s|$HOME|~|"
echo "version by usual name after: $(claude --version)"
echo "second start 12 s: $($D /out/raw/$T-tui2.raw 12000 - -- claude)"
