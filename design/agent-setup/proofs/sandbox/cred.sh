#!/bin/bash
# Experiment C. Usage: cred.sh write <future|past> <dir>   |   cred.sh status   |   cred.sh turn
export PATH="$HOME/.local/bin:$PATH"
case "$1" in
  write)
    now=$(date +%s)
    if [ "$2" = future ]; then exp=$(( (now + 86400) * 1000 )); else exp=$(( (now - 86400) * 1000 )); fi
    mkdir -p "$3"
    printf '{"claudeAiOauth":{"accessToken":"fake-access-AAA","refreshToken":"fake-refresh-BBB","expiresAt":%s,"scopes":["user:inference","user:profile"],"subscriptionType":"max"}}' "$exp" > "$3/.credentials.json"
    chmod 600 "$3/.credentials.json"; echo "wrote $2 expiresAt=$exp" ;;
  status)
    ls -l ~/.claude/.credentials.json; md5sum ~/.claude/.credentials.json
    timeout 60 claude auth status --json; echo "exit=$?"
    md5sum ~/.claude/.credentials.json ;;
  turn)
    rm -rf ~/.claude/debug
    timeout 90 claude --debug -p "say ok" < /dev/null > /tmp/c.out 2> /tmp/c.err; echo "exit=$? out=$(head -c 300 /tmp/c.out) err=$(head -c 300 /tmp/c.err)"
    grep -hiE "refresh|oauth|token|credential|EROFS|EACCES|read-only|EAI_AGAIN|401" ~/.claude/debug/*.txt 2>/dev/null | cut -c1-240 | head -40
    md5sum ~/.claude/.credentials.json ;;
esac
