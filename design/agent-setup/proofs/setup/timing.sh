#!/bin/bash
# timing.sh <label> : restores the source home (if /out/src-home.tgz exists and RESTORE=1) and times commands.
export DISABLE_AUTOUPDATER=1
cd "$HOME"
[ "${RESTORE:-0}" = 1 ] && tar xzf /out/src-home.tgz -C "$HOME"
t() { # t <runs> <name> cmd...
  runs=$1; name=$2; shift 2; all=""
  for i in $(seq $runs); do
    s=$(date +%s%N); timeout 40 "$@" >/tmp/t.out 2>&1 </dev/null; rc=$?; e=$(date +%s%N)
    all="$all $(( (e-s)/1000000 ))"
  done
  echo "$1 TIMING [$LABEL] $name: ms=[$all ] last_rc=$rc"
  [ "${SHOW:-0}" = 1 ] && head -c 600 /tmp/t.out | sed 's/^/     | /'
}
LABEL=$1
t 5 version claude --version
t 5 auth-status claude auth status --json
t 5 plugin-list claude plugin list --json
t 3 marketplace-list claude plugin marketplace list --json
SHOW=1 t 2 mcp-list-2servers claude mcp list
claude mcp remove poc-echo -s user >/dev/null 2>&1
SHOW=1 t 2 mcp-list-http-only claude mcp list
claude mcp remove poc-http -s user >/dev/null 2>&1
SHOW=1 t 2 mcp-list-none claude mcp list
claude mcp add --scope user poc-sleep -- sleep 300 >/dev/null 2>&1
SHOW=1 t 1 mcp-list-silent-stdio claude mcp list
claude mcp remove poc-sleep -s user >/dev/null 2>&1
claude mcp add --scope user --transport http poc-blackhole http://10.255.255.1:9/mcp >/dev/null 2>&1
SHOW=1 t 1 mcp-list-blackhole-http claude mcp list
pgrep -a sleep | head -3; echo "leftover sleep procs: $(pgrep -c sleep)"
