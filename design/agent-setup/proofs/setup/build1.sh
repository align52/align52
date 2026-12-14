#!/bin/bash
. /poc/lib.sh
cd "$HOME"
step auth-status claude auth status --json
step plain-files bash /poc/plain.sh
step mcp-add-stdio claude mcp add --scope user --transport stdio poc-echo -e POC_TOKEN=FAKE-ENV-SECRET -- cat
step mcp-add-http claude mcp add --scope user --transport http poc-http https://mcp.poc.invalid/mcp --header "Authorization: Bearer FAKE-MCP-SECRET"
step marketplace-list-before claude plugin marketplace list --json
step marketplace-add claude plugin marketplace add anthropics/claude-code
step marketplace-list-after claude plugin marketplace list --json
