# Shows questions 2 and 4 for Codex and OpenCode: what they ask in a fresh home under several made-up key hand-overs ($1 = case).
CASE="$1"; D=/poc/bin/ptydrv; A=/agents
mkdir -p "$HOME/.local/bin" "$HOME/.opencode" "$HOME/.codex" "$HOME/.config/opencode"
ln -s "$A"/.codex/packages/standalone/releases/*/bin/codex "$HOME/.local/bin/codex"; ln -s "$A/.opencode/bin" "$HOME/.opencode/bin"
export PATH="$HOME/.local/bin:$HOME/.opencode/bin:$PATH"
KEY=sk-MADE-UP-not-a-real-key-000000000000
tui() { n=$1; ms=$2; steps=$3; shift 3; echo "- $n: $($D /out/raw/oc-$CASE-$n.raw $ms $steps -- "$@")"; }
echo "## $CASE"
case "$CASE" in
  codex-login-key)
    printf %s "$KEY" | codex login --with-api-key; echo "login rc=$?"; codex login status; echo "status rc=$?"; ls -la "$HOME/.codex/auth.json" | sed "s|$HOME|~|"
    tui e0 12000 - codex; tui e1 15000 7000:0d codex; tui e2 19000 7000:0d,4000:0d codex ;;
  codex-login-key-trusted)
    printf 'check_for_update_on_startup = false\n[projects."/work"]\ntrust_level = "trusted"\n' > "$HOME/.codex/config.toml"
    printf %s "$KEY" | codex login --with-api-key; codex login status; echo "status rc=$?"
    tui e0 12000 - codex; tui e1 15000 7000:0d codex ;;
  codex-env-only)
    export OPENAI_API_KEY=$KEY CODEX_API_KEY=$KEY; codex login status; echo "status rc=$?"; tui e0 12000 - codex ;;
  codex-proxy-provider)
    printf 'model_provider = "a52proxy"\ncheck_for_update_on_startup = false\n[model_providers.a52proxy]\nname = "Made-up proxy outside the sandbox"\nbase_url = "http://127.0.0.1:9/v1"\nenv_key = "A52_PLACEHOLDER_KEY"\nwire_api = "responses"\n' > "$HOME/.codex/config.toml"
    export A52_PLACEHOLDER_KEY=placeholder-made-up; codex login status; echo "status rc=$?"
    tui e0 12000 - codex; tui e1 15000 7000:0d codex ;;
  codex-proxy-provider-trusted)
    printf 'model_provider = "a52proxy"\ncheck_for_update_on_startup = false\n[model_providers.a52proxy]\nname = "Made-up proxy outside the sandbox"\nbase_url = "http://127.0.0.1:9/v1"\nenv_key = "A52_PLACEHOLDER_KEY"\nwire_api = "responses"\n[projects."/work"]\ntrust_level = "trusted"\n' > "$HOME/.codex/config.toml"
    export A52_PLACEHOLDER_KEY=placeholder-made-up; tui e0 12000 - codex ;;
  opencode-env-key)
    export ANTHROPIC_API_KEY=sk-ant-api03-MADE-UP-not-a-real-key-0000000000000
    $D /out/raw/oc-$CASE-list.raw 30000 - -- opencode auth list; tr -d '\r' < /out/raw/oc-$CASE-list.raw | head -12
    tui e0 20000 - opencode; tui models 24000 12000:2f6d6f64656c73,1500:0d opencode ;;
  opencode-config-proxy)
    printf '{"$schema":"https://opencode.ai/config.json","autoupdate":false,"provider":{"anthropic":{"options":{"baseURL":"http://127.0.0.1:9/v1","apiKey":"placeholder-made-up"}}}}\n' > "$HOME/.config/opencode/opencode.json"
    $D /out/raw/oc-$CASE-list.raw 30000 - -- opencode auth list; tr -d '\r' < /out/raw/oc-$CASE-list.raw | head -12
    tui e0 20000 - opencode; tui models 24000 12000:2f6d6f64656c73,1500:0d opencode ;;
esac
echo "- home after kB=$(du -sk "$HOME" | cut -f1)"; [ -f "$HOME/.codex/config.toml" ] && { echo "- config.toml after:"; sed 's/^/    /' "$HOME/.codex/config.toml"; }
