# Shows question 1 briefly for Antigravity and Pi: fill a volume with the makers' installers ($1 = fill), then version and a 15 s interface start from the read-only volume ($1 = use, $2 = tag).
D=/poc/bin/ptydrv
if [ "$1" = fill ]; then
  t0=$(date +%s); curl -fsSL https://antigravity.google/cli/install.sh | bash; echo "INSTALL agy rc=$? seconds=$(( $(date +%s)-t0 )) MB=$(du -sm "$HOME" | cut -f1)"
  t0=$(date +%s); curl -fsSL https://pi.dev/install.sh -o /tmp/pi.sh; $D /tmp/pi.raw 240000 - -- sh /tmp/pi.sh; tr -d '\r' < /tmp/pi.raw | tail -8; echo "INSTALL pi seconds=$(( $(date +%s)-t0 )) MB=$(du -sm "$HOME" | cut -f1)"
  chmod -R a+rX "$HOME"; ls -la "$HOME" "$HOME/.local/bin"; find "$HOME" -maxdepth 4 -type l -exec ls -la {} + | head -20; du -sm "$HOME"/.[a-z]* | sort -n | tail -6
else
  T=$2; mkdir -p "$HOME/.local"; ln -s /agents2/.local/bin "$HOME/.local/bin"; export PATH="$HOME/.local/bin:$PATH"
  echo "## $T libc=$(ls /lib/ld-musl-x86_64.so.1 2>/dev/null || echo glibc)"
  for a in agy pi; do
    echo "- $a --version: $($D /out/raw/$T-$a-version.raw 30000 - -- $a --version)"; tr -d '\r' < /out/raw/$T-$a-version.raw | head -4 | cut -c1-200
    echo "- $a interface: $($D /out/raw/$T-$a-tui.raw 15000 - -- $a)"
  done
  echo "home kB=$(du -sk "$HOME" | cut -f1)"; find "$HOME" -mindepth 1 -maxdepth 3 | sed "s|$HOME|~|" | sort | head -30 | tr '\n' ' '; echo
fi
