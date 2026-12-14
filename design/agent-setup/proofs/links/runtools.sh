#!/bin/bash
# runtools.sh <image> <modes> <tool>...: on the laptop, one container per tool, four at a time, each with a time limit; output goes to files, never a pipe
export PATH="$LOCALAPPDATA/Programs/DockerDesktop/resources/bin:$PATH" MSYS_NO_PATHCONV=1
D="$(cd "$(dirname "$0")" && pwd)"; W=$(cygpath -w "$D"); img=$1; modes=$2; shift 2
for t in "$@"; do
  ( timeout ${LIMIT:-900} docker run --rm --name a52poc-links-run-$t --hostname poc -e OUT_SUFFIX="$OUT_SUFFIX" -v "$W:/poc" $img timeout ${LIMIT:-880} bash /poc/run.sh $t $modes > "$D/logs/run-$t.log" 2>&1 </dev/null; echo "exit $?" >> "$D/logs/run-$t.log" ) &
  while [ $(jobs -rp | wc -l) -ge ${PAR:-4} ]; do sleep 1; done
done; wait
