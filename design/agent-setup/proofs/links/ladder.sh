#!/bin/bash
# ladder.sh <tool>: find the whole order a quick library test tries: run it, note the first stand-in called, remove that stand-in, run again, until none is called
tool=$1; . /poc/tools/$tool.sh; export TERM=xterm-256color; BASE=$PATH; export REC_LOG=/tmp/ladder.log; unset BROWSER
for set in standins standins-nowin; do for disp in unset :0; do
  rm -rf /ladder; cp -a /$set /ladder; order=""
  for i in $(seq 1 30); do
    rm -f $REC_LOG; if [ $disp = unset ]; then unset DISPLAY; else export DISPLAY=$disp; fi
    PATH=/ladder:$BASE timeout 15 "${CMD[@]}" >/dev/null 2>&1 </dev/null; sleep 0.5   # an opener that is not waited for may still be writing its record
    n=$(sed -n 's/^STANDIN name=\([^ ]*\) argc=\([0-9]*\).*/\1(\2 args)/p' $REC_LOG 2>/dev/null | head -1); [ -z "$n" ] && break
    order="$order > $n"; rm -f /ladder/${n%%(*}
  done
  echo "LADDER $tool set=$set DISPLAY=$disp BROWSER=unset:${order:- (no stand-in called)}"
done; done >> /poc/out/$tool.txt
