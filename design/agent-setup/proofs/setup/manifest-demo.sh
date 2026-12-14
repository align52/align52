#!/bin/bash
export DISABLE_AUTOUPDATER=1
cd "$HOME"; C="$HOME/.claude"
mkdir -p /tmp/x /tmp/bundle && tar xzf /out/src-home.tgz -C /tmp/x
for p in CLAUDE.md skills agents commands keybindings.json; do cp -r "/tmp/x/.claude/$p" /tmp/bundle/; done
jq 'del(.enabledPlugins,.extraKnownMarketplaces)' /tmp/x/.claude/settings.json > /tmp/bundle/settings.json
mkdir -p "$C"; echo '{"bindings":[]}' > "$C/keybindings.json"     # the person already had this one
show() { jq -r '"applied=\(.applied) kept=\(.kept)", (.results[]|"  \(.state)\t\(.action)\t\(.path)")'; }
echo "--- run 1: first copy"; sh /poc/claude-apply.sh /tmp/bundle | show
echo "--- manifest"; jq -c '.files|to_entries[]|{path:.key,sha:.value.sha256[0:12]}' "$C/.a52-manifest.json"
echo "--- run 2: nothing changed"; sh /poc/claude-apply.sh /tmp/bundle | show
echo "--- edits: agent changed there; skill changed here; command changed on both; CLAUDE.md deleted there; the CLI itself rewrites settings.json"
echo "local note by the person" >> "$C/agents/poc-reviewer.md"
echo "new line from the source" >> /tmp/bundle/skills/poc-greeter/SKILL.md
echo "there" >> "$C/commands/poc-status.md"; echo "here" >> /tmp/bundle/commands/poc-status.md
rm "$C/CLAUDE.md"
timeout 100 claude plugin marketplace add anthropics/claude-code 2>&1 | tail -1
echo "--- run 3"; sh /poc/claude-apply.sh /tmp/bundle | show
echo "--- proof nothing of the person's was overwritten"
tail -1 "$C/agents/poc-reviewer.md"; tail -1 "$C/commands/poc-status.md"; tail -1 "$C/skills/poc-greeter/SKILL.md"; cat "$C/keybindings.json"; ls "$C"/*.incoming "$C"/*/*.incoming 2>/dev/null | sed "s#$C/##"
echo "--- inventory does not list the manifest or .incoming files as setup?"; sh /poc/claude-inventory.sh | jq -c '.files|keys'
