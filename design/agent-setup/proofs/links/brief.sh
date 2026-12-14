#!/bin/bash
# brief.sh <out file>...: one line per run: mode, stand-ins called with arguments, programs tried, first output line
for f in "$@"; do awk '
function flush(){ if(lab!="") printf "%s\n   S:%s\n   P:%s\n   O: %s\n", lab, s, p, o }
/^RUN /{flush(); lab=$0; s=""; p=""; o=""; sec=""; next}
/^end:/{lab=lab " [" $0 "]"; next}
/^--- output/{sec="o"; next} /^--- stand-in/{sec="s"; next} /^--- programs/{sec="p"; next} /^--- sockets/{sec="k"; next} /^--- network/{sec=""; next} /^--- while/{sec=""; next}
sec=="o"{ if(o=="") o=substr($0,1,260); next}
sec=="s"{ if($0 ~ /^STANDIN name/){ s=s " " substr($2,6) } else if($0 ~ /arg[0-9]+=/){ x=$0; sub(/^ +arg[0-9]+=/,"",x); s=s x } ; next}
sec=="p"{ if($1=="started"){x=$2; sub(/.*\//,"",x); p=p " +" x} else if($1=="not"){p=p " -" $3} else p=p " ?" $2 ":" $1; next}
END{flush()}' "$f"; done
