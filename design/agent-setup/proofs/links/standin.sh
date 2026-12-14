#!/bin/sh
# standin.sh: recording stand-in for an opener program; logs its name, arguments, BROWSER, DISPLAY and tty, then exits with STANDIN_EXIT (default 0)
L="${REC_LOG:-/tmp/rec.log}"
{
  printf 'STANDIN name=%s argc=%s t=%s\n' "$(basename "$0")" "$#" "$(date +%s.%N)"
  i=0; for a in "$@"; do i=$((i+1)); printf '  arg%s=[%s]\n' "$i" "$a"; done
  printf '  BROWSER=[%s] DISPLAY=[%s] stdin_tty=%s stdout_tty=%s parent=[%s]\n' "${BROWSER-<unset>}" "${DISPLAY-<unset>}" \
    "$([ -t 0 ] && echo y || echo n)" "$([ -t 1 ] && echo y || echo n)" "$(cat /proc/$PPID/cmdline 2>/dev/null | tr "\000" " " | cut -c1-120)"
} >>"$L"
[ -n "$STANDIN_SLEEP" ] && sleep "$STANDIN_SLEEP"
printf 'STANDIN-END name=%s exit=%s t=%s\n' "$(basename "$0")" "${STANDIN_EXIT:-0}" "$(date +%s.%N)" >>"$L"
exit "${STANDIN_EXIT:-0}"
