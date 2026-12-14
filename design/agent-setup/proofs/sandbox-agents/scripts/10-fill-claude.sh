# Shows question 1: one helper container fills a named volume with Claude Code using the maker's installer; prints time, size, layout.
set -u
t0=$(date +%s)
curl -fsSL https://claude.ai/install.sh | bash
rc=$?
t1=$(date +%s)
echo "INSTALL rc=$rc seconds=$((t1-t0)) libc=$(ls /lib/ld-musl-* 2>/dev/null | head -1)"
chmod -R a+rX "$HOME"
echo "--- layout"; find "$HOME" -maxdepth 5 \( -type f -o -type l \) -exec ls -la {} + | sed 's/^/  /'
echo "--- size"; du -sm "$HOME" "$HOME"/.local/share/claude 2>/dev/null
echo "--- version"; "$HOME/.local/bin/claude" --version
