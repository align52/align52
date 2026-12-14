#!/bin/bash
# HOST side (Git Bash). Q2: reach the CLI's loopback callback listener through `docker exec -i ... socat` only.
# usage: host-q2.sh TAG "step step ..."   step = wrong:HOSTHDR | good:HOSTHDR | v6 | nostate:HOSTHDR | err:HOSTHDR
export MSYS_NO_PATHCONV=1
export PATH="$LOCALAPPDATA/Programs/DockerDesktop/resources/bin:$PATH"
C=a52poc-a-1
TAG=$1; STEPS=$2
H=/tmp/$TAG-h.log; T=/tmp/$TAG-t.log
docker exec $C rm -f $H $T $T.meta
docker exec -d -e BROWSER=/poc/helper.sh -e HELPER_LOG=$H -e TERM=xterm-256color $C python3 /poc/drv.py --log $T --timeout 100 -- claude auth login
docker exec $C timeout 20 bash -c "until grep -q ARG: $H 2>/dev/null; do sleep 0.3; done; sleep 1"
PORT=$(docker exec $C python3 /poc/u.py port $H)
STATE=$(docker exec $C python3 /poc/u.py param state $H)
echo "port=$PORT state_len=${#STATE}"
docker exec $C ss -ltnH

tun() { # path hosthdr
  printf 'GET %s HTTP/1.1\r\nHost: %s\r\nConnection: close\r\n\r\n' "$1" "$2" \
   | docker exec -i $C timeout 30 socat -t 25 - TCP:127.0.0.1:$PORT 2>&1 \
   | docker exec -i $C python3 /poc/u.py red
  echo; echo "[tunnel exit ${PIPESTATUS[1]}]"
}
after() {
  echo "  cli alive: $(docker exec $C pgrep -fc 'claude auth login')  listener: $(docker exec $C ss -ltnH | tr -s ' ' | cut -d' ' -f4 | tr '\n' ' ')"
}
for s in $STEPS; do
  kind=${s%%:*}; hh=${s#*:}; hh=${hh//PORT/$PORT}
  echo "===== step $s (Host: $hh)"
  case $kind in
    wrong)   tun "/callback?code=dummy-code&state=wrong" "$hh" ;;
    good)    tun "/callback?code=dummy-code&state=$STATE" "$hh" ;;
    nostate) tun "/callback?code=dummy-code" "$hh" ;;
    err)     tun "/callback?error=access_denied&state=$STATE" "$hh" ;;
    other)   tun "/" "$hh" ;;
    v6)      docker exec $C timeout 5 socat -t 2 - 'TCP:[::1]:'$PORT </dev/null 2>&1 | head -2 ;;
  esac
  after
done
docker exec $C timeout 40 bash -c "while pgrep -f '[d]rv.py' >/dev/null; do sleep 0.5; done"; echo "[wait-for-exit rc=$?]"
echo "===== drv meta:"; docker exec $C cat $T.meta 2>/dev/null | docker exec -i $C python3 /poc/u.py red; echo
echo "===== terminal:"; docker exec $C python3 /poc/u.py text $T

