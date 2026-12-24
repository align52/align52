#!/bin/sh
# A malformed gitfile is an inert witness for recursive repository discovery.
set -eu
name="a52rt-git-boundary-$$"
trap 'docker rm -f "$name" >/dev/null 2>&1 || :' EXIT
trap 'exit 1' HUP INT TERM
docker run --name "$name" --rm --pull=never --network=none --memory=256m --cpus=1 \
    --read-only --tmpfs /fixture:rw,noexec,size=16m -e HOME=/fixture -e GIT_CONFIG_NOSYSTEM=1 \
    -e LC_ALL=C -i rust:bookworm sh -eu <<'GIT'
git init -q /fixture/project
cd /fixture/project
git -c user.name=Fixture -c user.email=fixture@example.invalid commit -qm base --allow-empty
git update-index --add --cacheinfo "160000,$(git rev-parse HEAD),member"
git -c user.name=Fixture -c user.email=fixture@example.invalid commit -qm gitlink
mkdir member
printf 'inert fixture\n' >member/.git
if git status --porcelain --ignore-submodules=none > /fixture/output 2>&1; then exit 1; fi
grep -F 'invalid gitfile format: member/.git' /fixture/output >/dev/null
git -c diff.ignoreSubmodules=all status --porcelain --ignore-submodules=all >/fixture/output
test ! -s /fixture/output
GIT
