#!/bin/bash
# usage: timeit.sh cmd...   prints output (first 30 lines), exit, wall seconds
s=$(date +%s.%N); out=$(timeout 30 "$@" </dev/null 2>&1); ec=$?; e=$(date +%s.%N)
echo "\$ $*"; echo "$out" | sed 's/\x1b\[[0-9;?]*[a-zA-Z]//g' | head -n 30 | cut -c1-300
python3 -c "print('  -> exit=$ec wall=%.2fs' % ($e-$s))"