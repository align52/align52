# Shows question 1 for Codex and OpenCode: runs the probe over the base images, same and other mount path, other user id.
cd "$(dirname "$0")/.." && . scripts/env.sh
run() { SBX_IMGHOME=$4 SBX_T=150 sbx "$2" "$3" -v "a52poc-sbx-agents:$5:ro" -- "sh /poc/31-probe-others.sh $5 $1" > out/31-$1.txt 2>&1; echo "$1 rc=$?"; }
run o-debian-root   debian:bookworm-slim -         /root        /agents &
run o-debian-other  debian:bookworm-slim 1234:1234 /home/x      /opt/a52/agents &
run o-ubuntu        ubuntu:24.04         1000:1000 /home/ubuntu /agents &
wait
run o-node          node:22-bookworm     1000:1000 /home/node   /agents &
run o-python        python:3.12-slim     -         /root        /agents &
run o-alpine        alpine:3.21          -         /root        /agents &
wait
