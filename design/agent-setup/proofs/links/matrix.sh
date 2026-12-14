#!/bin/bash
# matrix.sh <out file>...: one line per mode: stand-ins called (name/argument count), names not found, listening sockets, how the run ended
for f in "$@"; do echo "== $f"; awk '
function flush(){ if(lab!="") printf "%-15s S:%s | notfound:%s | listen:%s | %s%s\n", lab, (s==""?" -":s), (nf==""?" -":nf), l, e, w }
/^RUN /{flush(); lab=$NF; s=""; nf=""; l=""; e=""; w=""; sec=""; next}
/^end:/{e=$0; sub(/^end: /,"",e); sub(/stopped by harness at/,"stopped",e); sub(/tool exited at/,"exited",e); sub(/; exit status/," rc",e); next}
/^--- output/{sec="o"; next} /^--- stand-in/{sec="s"; next} /^--- programs/{sec="p"; next} /^--- sockets/{sec="k"; next} /^--- listening/{sec="l"; next} /^--- network/{sec=""; next}
/^--- while/{w=" | during-standin: " $8 " connect " $10 " bind"; sec=""; next}
sec=="s" && /^STANDIN name/{ split($2,a,"="); split($3,b,"="); s=s " " a[2] "/" b[2]; next}
sec=="p" && $1=="not"{ nf=nf " " $3; next}
sec=="l"{ l=l $0; next}
END{flush()}' "$f"; done
