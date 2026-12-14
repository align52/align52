#!/bin/sh
# claude-drift.sh <here.json> <there.json> [--json]
# Prints a short human list of differences between two inventories; with --json the full JSON form.
set -u
DIR=$(dirname "$0")
OUT=$(jq -n --slurpfile here "$1" --slurpfile there "$2" -f "$DIR/claude-drift.jq") || exit 2
if [ "${3:-}" = "--json" ]; then printf '%s\n' "$OUT"
else
  printf '%s\n' "$OUT" | jq -r 'if .same then "no differences" else "\(.count) difference(s):", (.summary[] | "  - " + .) end'
fi
printf '%s\n' "$OUT" | jq -e '.same' >/dev/null
