#!/bin/bash
. /poc/lib.sh
cd "$HOME"
export STEP_HEAD=14
step plugin-install claude plugin install commit-commands@claude-code-plugins --scope user
step plugin-list claude plugin list --json
step mcp-list claude mcp list
step mcp-get claude mcp get poc-http
echo "=== settings.json"; cat ~/.claude/settings.json
echo "=== .claude.json"; cat ~/.claude.json
echo "=== plugins dir"; ls -la ~/.claude/plugins; for f in installed_plugins.json known_marketplaces.json; do echo "--- $f"; cat ~/.claude/plugins/$f; echo; done
ls ~/.claude/plugins/*.json
echo "=== cache tree"; find ~/.claude/plugins/cache -maxdepth 4 | head -30
echo "=== sizes"; du -sh ~/.claude/plugins/* ~/.claude ~/.claude.json 2>/dev/null
echo "=== top of ~/.claude"; ls -la ~/.claude
