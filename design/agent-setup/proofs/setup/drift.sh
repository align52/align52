#!/bin/bash
# drift.sh <older-version> - make this machine differ from the source on purpose, then compare.
export DISABLE_AUTOUPDATER=1
cd "$HOME"
tar xzf /out/src-home.tgz -C "$HOME"
echo "--- pin an older CLI"
s=$(date +%s); curl -fsSL --max-time 60 https://claude.ai/install.sh | timeout 300 bash -s "$1" 2>&1 | tail -4; echo "   install rc=${PIPESTATUS[1]} secs=$(( $(date +%s)-s ))"
claude --version
jq -c '{installMethod,autoUpdates}' ~/.claude.json
echo "--- make it differ"
timeout 60 claude plugin disable commit-commands@claude-code-plugins 2>&1 | tail -1
timeout 60 claude mcp remove poc-http -s user 2>&1 | head -1
jq '.model="opus"' ~/.claude/settings.json > /tmp/s.json && cp /tmp/s.json ~/.claude/settings.json
echo "Also say goodbye." >> ~/.claude/skills/poc-greeter/SKILL.md
sh /poc/claude-inventory.sh > /out/inv-drift.json
echo "--- timings on the older CLI"; jq -c '.timings[]|{command,ms,rc}' /out/inv-drift.json
echo "--- human list"; sh /poc/claude-drift.sh /out/inv-source.json /out/inv-drift.json
echo "--- JSON form"; sh /poc/claude-drift.sh /out/inv-source.json /out/inv-drift.json --json | jq -c '{same,count},(.differences[])'
sh /poc/claude-drift.sh /out/inv-source.json /out/inv-drift.json --json > /out/drift.json
echo "--- any secret in outputs?"; grep -l FAKE /out/inv-*.json /out/drift.json || echo "none"
