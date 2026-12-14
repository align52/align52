#!/bin/bash
# digest.sh <out file>...: group the modes of each tool by what happened (stand-ins called, listening address, how it ended)
for f in "$@"; do echo "== $(basename $f .txt): $(grep -m1 '^version' $f | cut -c1-90)"; bash "$(dirname "$0")/matrix.sh" "$f" | tail -n +2 | awk '
{ mode=$1; $1=""; sig=$0; gsub(/[0-9]+\.[0-9]+s/,"",sig); gsub(/\| during-standin.*/,"",sig); gsub(/rc None/,"",sig); sig=gensub(/:([0-9]{5})\>/,":<random>","g",sig); gsub(/ +/," ",sig);
  if(!(sig in m)){order[++n]=sig} m[sig]=m[sig] " " mode }
END{for(i=1;i<=n;i++) printf "  [%s ]\n     %s\n", m[order[i]], order[i]}'; done
