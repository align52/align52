#!/bin/bash
# Writes the synthetic plain-file part of the setup into $HOME/.claude
set -e
C="$HOME/.claude"
mkdir -p "$C/skills/poc-greeter" "$C/agents" "$C/commands"
cat > "$C/settings.json" <<'EOF'
{
  "permissions": {
    "allow": ["Bash(git status)", "Bash(ls *)"],
    "deny": ["Read(./.env)", "Bash(curl *)"]
  },
  "env": { "A52_POC_FLAG": "1" },
  "model": "sonnet"
}
EOF
cat > "$C/CLAUDE.md" <<'EOF'
# Synthetic memory
- Always answer in short sentences.
- Prefer tabs in Makefiles.
EOF
cat > "$C/skills/poc-greeter/SKILL.md" <<'EOF'
---
name: poc-greeter
description: Greets the user. Synthetic skill for a proof of concept.
---
Say hello and name the current directory.
EOF
cat > "$C/agents/poc-reviewer.md" <<'EOF'
---
name: poc-reviewer
description: Synthetic reviewer subagent for a proof of concept.
tools: Read, Grep
---
You review code and list at most three problems.
EOF
cat > "$C/commands/poc-status.md" <<'EOF'
---
description: Synthetic command for a proof of concept
---
Summarise the git status of this folder.
EOF
cat > "$C/keybindings.json" <<'EOF'
{
  "bindings": [
    { "context": "Chat", "bindings": { "ctrl+e": "chat:externalEditor" } }
  ]
}
EOF
