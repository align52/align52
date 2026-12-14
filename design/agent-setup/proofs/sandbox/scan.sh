#!/bin/bash
# Runs a claude turn in the background and searches the sandbox for the gateway's secret.
# The marker is assembled here so that this file itself does not contain it.
M="REAL-SECRET-""MARKER-123"
export PATH="$HOME/.local/bin:$PATH"
timeout 90 claude -p "say ok" > /tmp/turn.out 2> /tmp/turn.err &
CP=$!
HITS=0; POLLS=0; SEEN=""
while kill -0 $CP 2>/dev/null; do
  POLLS=$((POLLS+1))
  HITS=$((HITS + $(grep -l -a -- "$M" /proc/[0-9]*/environ 2>/dev/null | wc -l)))
  for p in /proc/[0-9]*; do c=$(tr '\0' ' ' < $p/cmdline 2>/dev/null | cut -c1-40); case "$SEEN" in *"|$c|"*) ;; *) SEEN="$SEEN|$c|";; esac; done
  sleep 0.05
done
echo "--- polls while the turn ran: $POLLS; environ hits summed over polls: $HITS"
echo "--- distinct command lines seen: $SEEN"
wait $CP
echo "--- turn exit=$? stdout=$(cat /tmp/turn.out) stderr=$(head -c 300 /tmp/turn.err)"
echo "--- environ hits after the turn"
grep -l -a -- "$M" /proc/[0-9]*/environ 2>/dev/null | wc -l
echo "--- file hits in home and /tmp"
grep -r -l -a -- "$M" "$HOME" /tmp 2>/dev/null | wc -l
echo "--- placeholder present in own environment (control: the scan can find things)"
grep -c -a -- "placeholder" /proc/$$/environ
echo "--- files written to home"
find "$HOME/.claude" "$HOME/.claude.json" -type f 2>/dev/null | head -40
