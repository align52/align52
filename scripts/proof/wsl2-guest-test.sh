#!/bin/sh
# Run in a disposable Linux container with Git, with the kit mounted read-only.
set -eu
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
export HOME=$fixture
kit=$(dirname "$0")/wsl2-guest.sh
unset A52_WSL_LAPTOP A52_WSL_REMOTE A52_WSL_PROFILE
marker=1234567890abcdef1234567890abcdef
mkdir "$fixture/tools"
printf '#!/bin/sh\nexit 0\n' > "$fixture/tools/codex"
chmod 700 "$fixture/tools/codex"
PATH="$fixture/tools:$PATH"; export PATH
test "$(sh "$kit" prereq | head -1)" = codex
area=$(sh "$kit" allocate "$marker")
sh "$kit" prepare "$area" "$marker" codex "$fixture/tools/codex"
HOME=$area sh "$kit" verify-home "$area" "$marker"
test "$(HOME=$area SHELL=/bin/bash sh "$kit" verify-login "$area" "$marker")" = isolated
# Ubuntu greets a home once a day on standard output before the command runs.
printf '%s\n' 'echo "Message of the day"' > "$area/.hushed"
cat "$area/.bash_profile" >> "$area/.hushed" && mv "$area/.hushed" "$area/.bash_profile"
test "$(HOME=$area SHELL=/bin/bash sh "$kit" verify-login "$area" "$marker")" = isolated
git init -q "$fixture/seed"
git -C "$fixture/seed" -c user.name=Proof -c user.email=proof@example.invalid commit -q --allow-empty -m Proof
sh "$kit" clone "$area" "$marker" "$fixture/seed" 'Proof ü β'
test -d "$area/Proof ü β/.git"
HOME=$area; export HOME
. "$HOME/.profile"
A52_WSL_REMOTE=present A52_WSL_LAPTOP=present "$area/bin/codex" && exit 1
test ! -f "$area/agent-start"
# A sign-in check answers nothing and leaves no mark.
said=$(A52_WSL_REMOTE=present "$area/bin/codex" login status) && exit 1
test -z "$said"
test ! -f "$area/agent-start"
A52_WSL_REMOTE=present "$area/bin/codex"
test "$(sh "$kit" marked "$area" "$marker")" = reached
# Only Claude Code's home is marked as past its first run.
test ! -e "$area/.claude.json"
other=$(sh "$kit" allocate "$marker")
sh "$kit" prepare "$other" "$marker" claude "$fixture/tools/codex"
grep -q '"hasCompletedOnboarding":true' "$other/.claude.json"
sh "$kit" cleanup "$other" "$marker"
mkdir -p "$area/.local/share/align52"
echo retained > "$area/.local/share/align52/state"
sh "$kit" hold-rollout "$area" "$marker"
test -f "$area/.local/share/align52"
sh "$kit" release-rollout "$area" "$marker"
test "$(cat "$area/.local/share/align52/state")" = retained
sh "$kit" cleanup "$area" 00000000000000000000000000000000 && exit 1
test -f "$area/agent-start"
sh "$kit" cleanup "$area" "$marker"
test ! -e "$area"
echo 'PASS Linux fixture discovery, private profile, command isolation, Unicode clone and guarded teardown'
