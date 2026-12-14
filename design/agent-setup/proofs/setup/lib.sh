#!/bin/bash
# Shared helpers: home snapshot + timed step with before/after diff.
export DISABLE_AUTOUPDATER=1
snap() {
  (cd "$HOME" && find . -path ./.local/share/claude -prune -o -type f -printf '%s\t%p\n' | sort -t "$(printf '\t')" -k2) > "$1"
}
# step <name> <cmd...>: runs with a 120 s limit, prints rc, seconds, and files added/changed/removed
step() {
  name=$1; shift
  snap /tmp/snap.before
  s=$(date +%s.%N)
  timeout 120 "$@" > /tmp/step.out 2>&1 < /dev/null
  rc=$?
  e=$(date +%s.%N)
  snap /tmp/snap.after
  secs=$(awk -v s="$s" -v e="$e" 'BEGIN{printf "%.2f", e-s}')
  echo "### STEP $name rc=$rc secs=$secs"
  head -c 1500 /tmp/step.out | sed 's/^/    out| /'
  echo
  diff /tmp/snap.before /tmp/snap.after | grep '^[<>]' > /tmp/snap.diff
  n=$(wc -l < /tmp/snap.diff)
  bytes=$(grep '^>' /tmp/snap.diff | awk '{t+=$2} END{print t+0}')
  echo "    files: $n diff lines, bytes in new/changed files: $bytes"
  head -${STEP_HEAD:-25} /tmp/snap.diff | sed 's/^/    fs| /'
}
