#!/bin/sh
# A deterministic stand-in using the real Claude command adapter and hook.
set -eu
case "${1:-}" in
  --version|-v) echo '2.1.326 (Claude Code)'; exit ;;
  auth) echo '{"loggedIn":true}'; exit ;;
  -p|--print) exit ;;
esac
align52 event ready
align52 event turn_started 'Bench permission check'
decision=$(align52 hook claude < /opt/a52rt-question.json)
case "$decision" in
  *'"allow"'*) echo 'The bench permission was granted.'; touch "$HOME/a52rt-answered"; align52 event turn_finished 'Permission received.' ;;
  *) echo 'The bench permission was refused.'; exit 1 ;;
esac
