#!/bin/bash
# Recording stand-in for a browser opener. Never opens anything.
L=${HELPER_LOG:-/tmp/helper.log}
{
  echo "=== start=$(date +%s.%N) name=$0 argc=$# pid=$$ ppid=$PPID parent=$(tr '\0' ' ' < /proc/$PPID/cmdline) stdin_tty=$([ -t 0 ] && echo y || echo n) stdout_tty=$([ -t 1 ] && echo y || echo n)"
  for a in "$@"; do echo "ARG:$a"; done
} >> "$L"
if [ -n "$HELPER_ECHO" ]; then echo "HELPER-STDOUT-TEXT"; echo "HELPER-STDERR-TEXT" >&2; fi
if [ -n "$HELPER_SLEEP" ]; then sleep "$HELPER_SLEEP"; fi
echo "--- done=$(date +%s.%N) exit=${HELPER_EXIT:-0}" >> "$L"
exit "${HELPER_EXIT:-0}"
