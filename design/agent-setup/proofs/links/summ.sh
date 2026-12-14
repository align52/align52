#!/bin/bash
# summ.sh <out file>...: one short block per run: stand-in calls, programs tried, sockets, first output lines
for f in "$@"; do awk '
/^RUN /{print "\n## " $0; sec=""; n=0; next}
/^end:/{print "  " $0; next}
/^--- output/{sec="o"; n=0; next} /^--- stand-in/{sec="s"; next} /^--- programs/{sec="p"; printf "  progs:"; next} /^--- sockets/{if(sec=="p")print ""; sec="k"; next} /^--- listening/{sec="l"; next} /^--- network/{sec=""; next}
sec=="l"{ print "  LISTEN" $0; next} /^--- while/{print "  " $0; sec=""; next}
sec=="o"{ if(n<MAXO){print "  | " substr($0,1,330)}; n++; next}
sec=="s"{ if($0 ~ /^STANDIN name|arg[0-9]+=/) print "  S " substr($0,1,400); next}
sec=="p"{ if($1=="started"){x=$2; sub(/.*\//,"",x); printf " +%s", x} else if($1=="not"){printf " -%s", $3} else printf " ?%s:%s",$2,$1; next}
sec=="k"{ print "  K " $0; next}
' MAXO="${MAXO:-4}" "$f"; done
