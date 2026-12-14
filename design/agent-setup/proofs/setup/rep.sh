#!/bin/bash
# rep.sh <variant> - replication experiments, each run in a clean container.
export DISABLE_AUTOUPDATER=1
V=$1
cd "$HOME"
C="$HOME/.claude"
tm() { s=$(date +%s%N); timeout 120 "$@" < /dev/null; rc=$?; e=$(date +%s%N); echo "   [rc=$rc $(( (e-s)/1000000 )) ms] $*" | sed 's/FAKE[-A-Z]*/<secret>/g' >&2; }
inv() { sh /poc/claude-inventory.sh > "/out/inv-$V.json"; echo "--- drift source -> $V"; sh /poc/claude-drift.sh /out/inv-source.json "/out/inv-$V.json"; }
plain() { # plain files only; settings.json without the two plugin keys
  mkdir -p /tmp/x && tar xzf /out/src-home.tgz -C /tmp/x
  mkdir -p "$C"
  for p in CLAUDE.md keybindings.json skills agents commands; do cp -r "/tmp/x/.claude/$p" "$C/"; done
  jq 'del(.enabledPlugins,.extraKnownMarketplaces)' /tmp/x/.claude/settings.json > "$C/settings.json"
}
case "$V" in
3a)
  plain; inv ;;
3b)
  mkdir -p "$C"
  cat > "$C/settings.json" <<'EOF'
{ "extraKnownMarketplaces": { "claude-code-plugins": { "source": { "source": "github", "repo": "anthropics/claude-code" } } },
  "enabledPlugins": { "commit-commands@claude-code-plugins": true } }
EOF
  echo "--- right after writing settings.json only"
  tm claude plugin list --json | jq -c 'if type=="array" then [.[]|select(.id|endswith("@builtin")|not)|{id,version,enabled}] else . end' 2>/dev/null
  tm claude plugin marketplace list --json
  ls "$C/plugins" 2>&1 | head
  echo "--- headless start without sign-in: claude -p"
  tm claude -p "say hi" 2>&1 | head -5
  ls -la "$C/plugins" 2>&1 | head; claude plugin list --json | jq -c '[.[]|select(.id|endswith("@builtin")|not)|{id,version,enabled}]'
  echo "--- interactive start in a pseudo-terminal, 25 s, not signed in"
  timeout 25 script -qfc "claude" /tmp/tty.log < /dev/null > /dev/null 2>&1; echo "   rc=$?"
  sed 's/\x1b\[[0-9;?]*[a-zA-Z]//g' /tmp/tty.log | tr -d '\r' | grep -v '^\s*$' | head -12
  ls -la "$C/plugins" 2>&1 | head
  claude plugin list --json | jq -c '[.[]|select(.id|endswith("@builtin")|not)|{id,version,enabled}]'
  claude plugin marketplace list --json | jq -c .
  sh /poc/claude-inventory.sh > /out/inv-3b-before.json; echo "--- drift source -> 3b before install"; sh /poc/claude-drift.sh /out/inv-source.json /out/inv-3b-before.json | grep -i -E 'plugin|marketplace'
  echo "--- now the CLI: install only (no marketplace add)"
  tm claude plugin install commit-commands@claude-code-plugins --scope user
  claude plugin list --json | jq -c '[.[]|select(.id|endswith("@builtin")|not)|{id,version,enabled}]'
  inv ;;
3c)
  plain
  tm claude plugin marketplace add anthropics/claude-code
  tm claude plugin install commit-commands@claude-code-plugins --scope user
  tm claude mcp add --scope user --transport stdio poc-echo -e "POC_TOKEN=$POC_TOKEN" -- cat
  printf '{"type":"http","url":"https://mcp.poc.invalid/mcp","headers":{"Authorization":"Bearer %s"}}' "$POC_BEARER" > /tmp/http.json
  s=$(date +%s%N); timeout 60 claude mcp add-json --scope user poc-http - < /tmp/http.json; echo "   [rc=$? $(( ($(date +%s%N)-s)/1000000 )) ms] claude mcp add-json --scope user poc-http - (secret on stdin)"
  rm /tmp/http.json
  inv ;;
*) echo "unknown variant"; exit 2 ;;
esac
