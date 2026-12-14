#!/bin/bash
# rep-e.sh prep|apply - what is in ~/.claude.json and what happens when it is copied wholesale.
export DISABLE_AUTOUPDATER=1
cd "$HOME"
red() { sed -E 's/FAKE[-A-Z]*/<secret>/g; s/"(machineID|userID)": "([0-9a-f]{8})[0-9a-f]*"/"\1": "\2…"/'; }
case "$1" in
prep)
  tar xzf /out/src-home.tgz -C "$HOME"
  mkdir -p ~/work/poc-proj && cd ~/work/poc-proj && git init -q .
  claude mcp add --scope local poc-local -e K=FAKE-LOCAL-SECRET -- cat
  echo "--- project entry the CLI wrote (local-scope MCP)"; jq '.projects' ~/.claude.json | red
  # synthetic additions standing in for what a signed-in, used machine has (shape from the vendor docs; values fake)
  jq '.projects["/home/dev/work/poc-proj"].hasTrustDialogAccepted=true
      | .oauthAccount={emailAddress:"synthetic@example.invalid",accountUuid:"00000000-0000-0000-0000-000000000000",organizationUuid:"11111111-1111-1111-1111-111111111111",organizationName:"Synthetic Org"}
      | .hasCompletedOnboarding=true' ~/.claude.json > /out/src-claudejson.json
  echo "--- keys in the source file"; jq -c 'keys' /out/src-claudejson.json
  ;;
apply)
  echo "--- a new machine makes its own identity: delete the file, run one command"
  jq -c '{machineID,userID,firstStartTime}' ~/.claude.json | red
  rm ~/.claude.json; claude plugin list --json >/dev/null 2>&1; claude mcp list >/dev/null 2>&1
  jq -c '{machineID,userID,firstStartTime,keys:keys}' ~/.claude.json | red
  echo "--- now copy the source file wholesale"
  cp /out/src-claudejson.json ~/.claude.json
  jq -c '{machineID,userID,firstStartTime}' ~/.claude.json | red
  echo "secrets in clear text in the copied file: $(grep -c 'FAKE' ~/.claude.json) lines"; grep -n 'FAKE' ~/.claude.json | red
  echo "--- auth status with a copied account block but no credentials"
  claude auth status --json | jq -c '{loggedIn,authMethod,email,orgName}'
  claude auth status --text 2>&1 | head -5
  echo "--- trust and local-scope server travel with the absolute path"
  mkdir -p ~/work/poc-proj && cd ~/work/poc-proj
  timeout 40 claude mcp list 2>&1 | red
  timeout 20 claude mcp get poc-local 2>&1 | red | head -8
  echo "--- same folder name elsewhere is not covered"
  mkdir -p ~/elsewhere/poc-proj && cd ~/elsewhere/poc-proj && timeout 40 claude mcp list 2>&1 | red
  cd ~; sh /poc/claude-inventory.sh > /out/inv-3e.json; echo "--- inventory global_json + sign_in"; jq -c '{sign_in,global_json}' /out/inv-3e.json
  echo "--- drift source -> 3e (MCP only)"; sh /poc/claude-drift.sh /out/inv-source.json /out/inv-3e.json | grep -E 'MCP|sign|no diff'
  ;;
esac
