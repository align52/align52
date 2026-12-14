# Shows question 1 for Codex: the signed-in interface puts a 486 MB "app-server-daemon" package in its home; pre-filling the volume and linking ~/.codex/packages to it avoids the copy ($1 = fill | use | use-nolink).
D=/poc/bin/ptydrv; K=sk-MADE-UP-not-a-real-key-000000000000
case "$1" in
  fill) export PATH="$HOME/.local/bin:$PATH"; printf %s $K | codex login --with-api-key >/dev/null 2>&1
        t0=$(date +%s); $D /tmp/x.raw 25000 - -- codex; rm -f "$HOME/.codex/auth.json"; chmod -R a+rX "$HOME"
        echo "seconds=$(( $(date +%s)-t0 ))"; du -sm "$HOME/.codex/packages"/*; ls -la "$HOME/.codex/packages"/*/ ;;
  use*) mkdir -p "$HOME/.local/bin" "$HOME/.codex"; ln -s /agents/.codex/packages/standalone/releases/*/bin/codex "$HOME/.local/bin/codex"; export PATH="$HOME/.local/bin:$PATH"
        [ "$1" = use ] && ln -s /agents/.codex/packages "$HOME/.codex/packages"
        printf 'check_for_update_on_startup = false\n' > "$HOME/.codex/config.toml"
        printf %s $K | codex login --with-api-key >/dev/null 2>&1
        echo "## $1: $($D /out/raw/oc-codex-$1.raw 16000 9000:1b4f51 -- codex) home_kB=$(du -sk "$HOME" | cut -f1)"; ls -la "$HOME/.codex/" | grep packages ;;
esac
