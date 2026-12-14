#!/bin/bash
# Times one turn; arguments are extra NAME=value settings for the run.
export PATH="$HOME/.local/bin:$PATH"
for kv in "$@"; do export "$kv"; done
s=$(date +%s%N)
timeout 100 claude -p "say ok" < /dev/null > /tmp/t.out 2> /tmp/t.err
rc=$?
e=$(date +%s%N)
echo "settings=[$*] exit=$rc ms=$(( (e - s) / 1000000 )) out=$(head -c 200 /tmp/t.out) err=$(head -c 300 /tmp/t.err)"
