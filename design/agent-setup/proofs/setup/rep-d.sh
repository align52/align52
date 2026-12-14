#!/bin/bash
# rep-d.sh <label> - runs as the target user after ~/.claude/plugins (+settings.json) was copied wholesale.
export DISABLE_AUTOUPDATER=1
L=$1; cd "$HOME"; P="$HOME/.claude/plugins"
show() { claude plugin list --json 2>&1 | jq -c '[.[]|select(.id|endswith("@builtin")|not)|{id,version,enabled,installPath,errors}]' 2>&1; claude plugin marketplace list --json 2>&1 | jq -c . ; }
echo "whoami=$(id -un) HOME=$HOME"
echo "--- lines that carry the old home"
grep -n '/home/dev' "$P/installed_plugins.json" "$P/known_marketplaces.json" | sed "s#$P/##"
grep -rl '/home/dev' "$P" --include='*' 2>/dev/null | grep -v '/\.git/' | sed "s#$P/##" | head -5
echo "--- CLI view right after the copy"
show
claude plugin list 2>&1 | head -12
echo "--- does the CLI rewrite the registry by itself?"
grep -c '/home/dev' "$P/installed_plugins.json" "$P/known_marketplaces.json" | sed "s#$P/##"
sh /poc/claude-inventory.sh > "/out/inv-$L.json"; echo "--- drift source -> $L"; sh /poc/claude-drift.sh /out/inv-source.json "/out/inv-$L.json" | grep -v -E 'MCP|md |json missing|md missing'
if [ "${FIX:-0}" = 1 ]; then
  echo "--- repair A: rewrite the home prefix in the two registry files"
  sed -i "s#/home/dev/#$HOME/#g" "$P/installed_plugins.json" "$P/known_marketplaces.json"
  show
  sh /poc/claude-inventory.sh > "/out/inv-$L-fixed.json"; sh /poc/claude-drift.sh /out/inv-source.json "/out/inv-$L-fixed.json" | grep -i -E 'plugin|market|no diff'
fi
