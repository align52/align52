# Shows question 1 (numbers): wall time of a sandbox start until `claude --version` answers, with the volume mounted, against a start without it.
cd "$(dirname "$0")/.." && . scripts/env.sh
for i in 1 2 3; do
  t=$(date +%s%N); sbx debian:bookworm-slim - -- 'true' >/dev/null 2>&1; a=$(( ($(date +%s%N)-t)/1000000 ))
  t=$(date +%s%N); sbx debian:bookworm-slim - -v a52poc-sbx-agents:/agents:ro -- 'mkdir -p $HOME/.local/bin; ln -s /agents/.local/share/claude/versions/* $HOME/.local/bin/claude; $HOME/.local/bin/claude --version' >/dev/null 2>&1; b=$(( ($(date +%s%N)-t)/1000000 ))
  echo "run $i: bare sandbox start+stop ${a} ms; with agents volume + claude --version ${b} ms"
done
