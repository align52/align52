# Shows question 1 briefly for Pi: the installer under a pty with Enter sent to its one question, then layout; `use` probes it from the read-only volume.
D=/poc/bin/ptydrv
if [ "$1" = fill ]; then
  b0=$(du -sm "$HOME" | cut -f1); t0=$(date +%s); curl -fsSL https://pi.dev/install.sh -o /tmp/pi.sh; $D /tmp/pi.raw 280000 8000:0d,20000:0d -- sh /tmp/pi.sh; tr -d '\r' < /tmp/pi.raw | tail -12 | cut -c1-200
  echo "INSTALL pi seconds=$(( $(date +%s)-t0 )) added_MB=$(( $(du -sm "$HOME" | cut -f1)-b0 ))"; chmod -R a+rX "$HOME"; ls -la "$HOME" "$HOME/.local/bin"; du -sm "$HOME"/.[a-z]* "$HOME"/.local/* 2>/dev/null | sort -n | tail -6
else
  mkdir -p "$HOME/.local"; ln -s /agents2/.local/bin "$HOME/.local/bin"; export PATH="$HOME/.local/bin:$PATH"
  echo "## $2 uid=$(id -u)"; echo "- pi --version: $($D /out/raw/$2-pi-version.raw 30000 - -- pi --version)"; tr -d '\r' < /out/raw/$2-pi-version.raw | head -4 | cut -c1-200
  echo "- pi interface: $($D /out/raw/$2-pi-tui.raw 15000 - -- pi)"; echo "home kB=$(du -sk "$HOME" | cut -f1)"
fi
