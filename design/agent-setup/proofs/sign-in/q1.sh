#!/bin/bash
# Q1: port per run, listening address family.
export BROWSER=/poc/helper.sh TERM=xterm-256color
for i in 1 2 3 4 5; do
  export HELPER_LOG=/tmp/q1-h$i.log
  rm -f $HELPER_LOG
  if [ $i = 1 ]; then ( sleep 6; ss -ltnpH > /tmp/q1-ss.txt 2>&1 ) & fi
  python3 /poc/drv.py --log /tmp/q1-t$i.log --timeout 9 -- claude auth login > /tmp/q1-m$i.txt
  echo "run $i: port=$(python3 /poc/u.py port $HELPER_LOG) helper_calls=$(grep -c '^===' $HELPER_LOG) $(grep '^===' $HELPER_LOG | sed 's/start=[0-9.]* //') drv=$(cat /tmp/q1-m$i.txt)"
done
wait
echo "--- ss while login waits (run 1):"; cat /tmp/q1-ss.txt
echo "--- helper URL (run 1, cut):"; python3 /poc/u.py urls /tmp/q1-h1.log
echo "--- terminal (run 1):"; python3 /poc/u.py text /tmp/q1-t1.log
echo "--- cmp:"; python3 /poc/u.py cmp /tmp/q1-h1.log /tmp/q1-t1.log
