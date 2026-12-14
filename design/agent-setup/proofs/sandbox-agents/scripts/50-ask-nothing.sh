#!/bin/sh
# Runs inside a throwaway container as root. Made-up token only; no sign-in.
# Question: what does Claude Code do with its "ask nothing" flag in a container, as root and as another user,
# and which first-run questions are left with it.
set -u
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq >/dev/null 2>&1
apt-get install -y -qq curl ca-certificates >/dev/null 2>&1
echo "apt rc=$?"
export HOME=/opt/h; mkdir -p "$HOME"
t0=$(date +%s); curl -fsSL https://claude.ai/install.sh | bash >/tmp/install.log 2>&1; echo "install rc=$? seconds=$(( $(date +%s)-t0 ))"
chmod -R a+rX /opt/h
C=/opt/h/.local/bin/claude
echo "version: $($C --version 2>&1 | head -1)"
export DISABLE_AUTOUPDATER=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
export ANTHROPIC_AUTH_TOKEN=made-up-token-000
mkdir -p /work && chmod 777 /work && cd /work
AS="setpriv --reuid 1000 --regid 1000 --clear-groups"

strip() { sed -e 's/\x1b\[[0-9;?]*[a-zA-Z]/ /g' -e 's/\x1b[()][A-Z0-9]//g' -e 's/\x1b\][^\x07]*\x07//g' -e 's/\r/\n/g' "$1" | tr -s ' ' | grep -v '^ *$'; }

echo; echo "=== A. print mode, root, flag given"
HOME=/tmp/hA timeout 40 $C -p "say hi" --dangerously-skip-permissions 2>&1 | head -6; echo "rc=$?"
echo; echo "=== B. print mode, root, flag given, IS_SANDBOX=1"
HOME=/tmp/hB IS_SANDBOX=1 timeout 40 $C -p "say hi" --dangerously-skip-permissions 2>&1 | head -6
echo; echo "=== C. print mode, uid 1000, flag given"
$AS env HOME=/tmp/hC timeout 40 $C -p "say hi" --dangerously-skip-permissions 2>&1 | head -6
echo; echo "=== C2. print mode, uid 1000, no flag (for comparison)"
$AS env HOME=/tmp/hC2 timeout 40 $C -p "say hi" 2>&1 | head -6

# Interactive runs through a pty made by script(1); the screen text is what is judged.
screen() { # label home extra-env command...
  label="$1"; h="$2"; shift 2
  echo; echo "=== $label"
  ( sleep 13 ) | $AS env HOME="$h" TERM=xterm-256color "$@" timeout 15 script -qfc "stty rows 40 cols 120; $C $FLAGS" "/tmp/$(basename "$h").raw" >/dev/null 2>&1
  strip "/tmp/$(basename "$h").raw" | grep -iE "bypass|accept|trust|dangerous|permission|exit|welcome|login|theme|/work|responsib|sandbox|root" | awk '!seen[$0]++' | head -14
}
seed() { # home trust(yes|no) bypass(yes|no)
  $AS mkdir -p "$1/.claude"
  if [ "$2" = yes ]; then $AS sh -c "printf '%s' '{\"hasCompletedOnboarding\":true,\"projects\":{\"/work\":{\"hasTrustDialogAccepted\":true}}}' > $1/.claude.json"
  else $AS sh -c "printf '%s' '{\"hasCompletedOnboarding\":true}' > $1/.claude.json"; fi
  [ "$3" = yes ] && $AS sh -c "printf '%s' '{\"skipDangerousModePermissionPrompt\":true}' > $1/.claude/settings.json"
  return 0
}
FLAGS="--dangerously-skip-permissions"
seed /tmp/hD yes no;  screen "D. interactive, uid 1000, flag, folder trusted, nothing else written" /tmp/hD
seed /tmp/hE yes yes; screen "E. as D, plus skipDangerousModePermissionPrompt in settings.json" /tmp/hE
seed /tmp/hF no yes;  screen "F. as E, but folder NOT marked trusted" /tmp/hF
FLAGS=""
seed /tmp/hG no no;   screen "G. interactive, uid 1000, no flag, folder NOT marked trusted (for comparison)" /tmp/hG
seed /tmp/hH yes no;  screen "H. interactive, uid 1000, no flag, folder trusted (for comparison)" /tmp/hH
echo; echo "=== root, interactive, flag, IS_SANDBOX=1, trusted + setting"
mkdir -p /tmp/hR/.claude; printf '%s' '{"hasCompletedOnboarding":true,"projects":{"/work":{"hasTrustDialogAccepted":true}}}' > /tmp/hR/.claude.json; printf '%s' '{"skipDangerousModePermissionPrompt":true}' > /tmp/hR/.claude/settings.json
( sleep 13 ) | env HOME=/tmp/hR TERM=xterm-256color IS_SANDBOX=1 timeout 15 script -qfc "stty rows 40 cols 120; $C --dangerously-skip-permissions" /tmp/hR.raw >/dev/null 2>&1
strip /tmp/hR.raw | grep -iE "bypass|accept|trust|dangerous|permission|exit|welcome|login|/work|root" | awk '!seen[$0]++' | head -10

echo; echo "=== Codex: flags its help names"
export HOME=/opt/c; mkdir -p "$HOME"
t0=$(date +%s); curl -fsSL https://chatgpt.com/codex/install.sh | sh >/tmp/codex-install.log 2>&1; echo "codex install rc=$? seconds=$(( $(date +%s)-t0 ))"
X=$(command -v codex || ls /opt/c/.local/bin/codex /opt/c/.codex/bin/codex 2>/dev/null | head -1)
echo "codex: $($X --version 2>&1 | head -1)"
$X --help 2>&1 | grep -iE -A3 "dangerously|yolo|--sandbox|ask-for-approval|full-auto" | cut -c1-170 | head -40
