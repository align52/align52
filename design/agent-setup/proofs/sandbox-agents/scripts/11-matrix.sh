# Shows question 1: runs the Claude Code probe over five base images, both volumes (glibc, musl), same and other mount path, other user ids.
cd "$(dirname "$0")/.." && . scripts/env.sh
run() { # tag image user imghome volume mountpath
  SBX_IMGHOME=$4 SBX_T=120 sbx "$2" "$3" -v "$5:$6:ro" -- "sh /poc/11-probe-claude.sh $6 $1" > out/11-$1.txt 2>&1; echo "$1 rc=$?"
}
run debian-root      debian:bookworm-slim -         /root        a52poc-sbx-agents      /agents
run debian-otherpath debian:bookworm-slim -         /root        a52poc-sbx-agents      /opt/a52/agents
run debian-uid1234   debian:bookworm-slim 1234:1234 /home/x      a52poc-sbx-agents      /agents
run ubuntu-uid1000   ubuntu:24.04         1000:1000 /home/ubuntu a52poc-sbx-agents      /agents
run node-uid1000     node:22-bookworm     1000:1000 /home/node   a52poc-sbx-agents      /agents
run python-root      python:3.12-slim     -         /root        a52poc-sbx-agents      /agents
run alpine-glibcvol  alpine:3.21          -         /root        a52poc-sbx-agents      /agents
run alpine-muslvol   alpine:3.21          -         /root        a52poc-sbx-agents-musl /agents
run debian-muslvol   debian:bookworm-slim -         /root        a52poc-sbx-agents-musl /agents
