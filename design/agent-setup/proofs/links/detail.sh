#!/bin/bash
# detail.sh <tool> <mode> [n]: the stand-in arguments, the last n output lines and the waiting figures of one run
awk -v m="$2" '/^RUN /{p=($NF==m)} p' out/$1.txt | awk -v n="${3:-4}" '
/^--- output/{sec="o"; next} /^--- stand-in/{sec="s"; next} /^--- programs/{sec="p"; next} /^--- sockets/{sec=""} /^--- while/{w=$0}
sec=="o" && !/^\[ *[0-9.]+\] ([78]|[⠙⠹⠸⠼⠴⠦⠧⠇⠏⠋⣾⣽⣻⢿⡿⣟⣯⣷].*)?$/ {o[++c]=$0}
sec=="s" && /arg[0-9]+=|^STANDIN/ {print "  " substr($0,1,330)}
END{for(i=(c>n?c-n+1:1);i<=c;i++) print "  | " substr(o[i],1,230); if(w!="") print "  " w}'
