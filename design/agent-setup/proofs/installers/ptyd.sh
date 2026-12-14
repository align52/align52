#!/bin/bash
# usage: ptyd.sh <tag> <seconds> [--answer REGEX=TEXT ...] -- cmd args...
# runs cmd under a pty (stdin stays open) with recording browser helpers first on PATH and in BROWSER
tag=$1; secs=$2; shift 2
mkdir -p /tmp/fake /tmp/rec
for n in xdg-open sensible-browser x-www-browser gnome-open www-browser firefox google-chrome chromium wslview open gio kde-open; do
  printf '#!/bin/sh\necho "HELPER=%s ARGS=$*" >> /tmp/rec/calls.log\nexit 0\n' "$n" > /tmp/fake/$n; chmod +x /tmp/fake/$n; done
printf '#!/bin/sh\necho "HELPER=BROWSER-env ARGS=$*" >> /tmp/rec/calls.log\nexit 0\n' > /tmp/fake/rec-browser; chmod +x /tmp/fake/rec-browser
rm -f /tmp/rec/calls.log /tmp/rec/$tag.log
export PATH="/tmp/fake:$PATH" BROWSER=/tmp/fake/rec-browser TERM=xterm-256color
( sleep $((secs-5)); python3 - <<'PY'
for f in ['/proc/net/tcp','/proc/net/tcp6']:
    for l in open(f).read().splitlines()[1:]:
        p=l.split()
        if p[3]=='0A': print('LISTEN', f.split('/')[-1], 'addr', p[1].split(':')[0][-8:], 'port', int(p[1].split(':')[-1],16))
PY
) > /tmp/rec/$tag.listen 2>&1 &
python3 /poc/ptydrive.py $secs /tmp/rec/$tag.log "$@"
wait
echo "--terminal"; python3 /poc/show.py /tmp/rec/$tag.log 45
echo "--helper calls"; if [ -f /tmp/rec/calls.log ]; then python3 /poc/show.py /tmp/rec/calls.log; else echo "(none)"; fi
echo "--listeners 5 s before the limit"; cat /tmp/rec/$tag.listen