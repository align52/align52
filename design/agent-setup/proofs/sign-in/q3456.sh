#!/bin/bash
# Q3-Q6, runs inside the container.
export TERM=xterm-256color
D="python3 /poc/drv.py"
show() { echo "  drv: $(cat $1.meta)"; echo "  terminal:"; python3 /poc/u.py text $1 | sed 's/^/    | /'; }
hl() { [ -f $1 ] && sed -E 's/^ARG:.*/ARG:(url, see below)/' $1 | sed 's/^/    h| /'; [ -f $1 ] && python3 /poc/u.py urls $1 | sed 's/^/    hurl| /'; [ -f $1 ] || echo "    h| (helper never called)"; }
ssat() { ( sleep $1; ss -ltnpH > $2 2>&1 ) & }

case $1 in
q3)
  unset BROWSER DISPLAY
  echo "### 3a no BROWSER, paste 'dummy-code'"
  ssat 4 /tmp/q3a-ss; $D --log /tmp/q3a --timeout 30 --send 'Paste code here if prompted >::dummy-code\r' -- claude auth login >/dev/null; wait
  show /tmp/q3a; echo "  ss at 4s: $(cat /tmp/q3a-ss)"
  echo "### 3b no BROWSER, paste 'dummy-code#wrongstate'"
  $D --log /tmp/q3b --timeout 30 --send 'Paste code here if prompted >::dummy-code#wrongstate\r' -- claude auth login >/dev/null
  show /tmp/q3b
  echo "### 3c BROWSER helper (to learn state), paste 'dummy-code#<real state>'"
  export BROWSER=/poc/helper.sh HELPER_LOG=/tmp/q3c-h; rm -f $HELPER_LOG
  $D --log /tmp/q3c --timeout 30 --send 'Paste code here if prompted >::dummy-code#{STATE}\r' -- claude auth login >/dev/null
  show /tmp/q3c
  ;;
q4)
  export BROWSER=/poc/helper.sh
  echo "### 4a helper exits 1, and writes to stdout/stderr"
  export HELPER_LOG=/tmp/q4a-h HELPER_EXIT=1 HELPER_ECHO=1; rm -f $HELPER_LOG
  ssat 5 /tmp/q4a-ss; $D --log /tmp/q4a --timeout 9 -- claude auth login >/dev/null; wait
  show /tmp/q4a; hl $HELPER_LOG; echo "  ss at 5s: $(cat /tmp/q4a-ss)"
  unset HELPER_EXIT HELPER_ECHO
  echo "### 4b helper sleeps 20 s"
  export HELPER_LOG=/tmp/q4b-h HELPER_SLEEP=20; rm -f $HELPER_LOG
  ssat 5 /tmp/q4b-ss; $D --log /tmp/q4b --timeout 28 --mark 'Opening browser' --mark 'Paste code here' -- claude auth login >/dev/null; wait
  show /tmp/q4b; hl $HELPER_LOG; echo "  ss at 5s: $(cat /tmp/q4b-ss)"
  unset HELPER_SLEEP
  echo "### 4c BROWSER with arguments: '/poc/helper.sh --flag %s'"
  export HELPER_LOG=/tmp/q4c-h BROWSER='/poc/helper.sh --flag %s'; rm -f $HELPER_LOG
  $D --log /tmp/q4c --timeout 8 -- claude auth login >/dev/null
  show /tmp/q4c; hl $HELPER_LOG
  ;;
q5)
  unset BROWSER
  names="xdg-open sensible-browser x-www-browser www-browser wslview gnome-open gio open firefox google-chrome chromium chromium-browser explorer.exe cmd.exe powershell.exe rundll32 start"
  mk() { rm -rf /tmp/shim; mkdir /tmp/shim; for n in $names; do case " $2 " in *" $n "*) ;; *) cp /poc/helper.sh /tmp/shim/$n; chmod +x /tmp/shim/$n;; esac; done; }
  run() { # tag  display  omit
    mk x "$3"; export HELPER_LOG=/tmp/$1-h; rm -f $HELPER_LOG
    if [ -n "$2" ]; then export DISPLAY=$2; else unset DISPLAY; fi
    PATH=/tmp/shim:$PATH $D --log /tmp/$1 --timeout 8 -- claude auth login >/dev/null
    echo "### $1 DISPLAY='$2' omitted='$3'"; show /tmp/$1; hl $HELPER_LOG
  }
  run q5a "" ""
  run q5b ":0" ""
  run q5c ":0" "xdg-open"
  run q5d "" "xdg-open"
  ;;
q6)
  echo "### 6a setup-token with BROWSER helper"
  export BROWSER=/poc/helper.sh HELPER_LOG=/tmp/q6a-h; rm -f $HELPER_LOG
  ssat 6 /tmp/q6a-ss; $D --log /tmp/q6a --timeout 10 -- claude setup-token >/dev/null; wait
  show /tmp/q6a; hl $HELPER_LOG; echo "  ss at 6s: $(cat /tmp/q6a-ss)"
  [ -f $HELPER_LOG ] && python3 /poc/u.py cmp $HELPER_LOG /tmp/q6a
  echo "### 6b setup-token without BROWSER"
  unset BROWSER DISPLAY
  $D --log /tmp/q6b --timeout 10 -- claude setup-token >/dev/null
  show /tmp/q6b
  ;;
esac
