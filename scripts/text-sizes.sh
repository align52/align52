#!/bin/bash
# The type check at every text size (the core's `text_size`: small, default, large) and at window
# widths 720, 1180 and 1800: nothing may clip, wrap badly or come out of line at any of them. The three sizes run side by side; ui/dist must be
# built, and must not be built again while this runs. Prints each check's last line; exits non-zero when any failed.
# usage: scripts/text-sizes.sh
cd "$(dirname "$0")/.." || exit 1
. ./scripts/test-folder.sh
fixture_folder align52-text
out="$fixture_tmp"
run_check() {
  local name="$1"
  shift
  "$@" > "$out/$name.log" 2>&1 || touch "$out/$name.failed"
}
for text in small default large; do
  (
    for width in 720 1180 1800; do
      TEXT=$text WIDTH=$width run_check "$text-type-$width" node scripts/type-check.cjs
    done
  ) &
done
wait
fails=0
for log in "$out"/*.log; do
  last="$(tail -1 "$log")"
  if [ -f "${log%.log}.failed" ]; then
    fails=$((fails + 1))
    tail -n 10 "$log" | sed 's/^/  /'
  fi
  echo "$(basename "$log"): $(echo "$last" | cut -c1-90)"
done
rm -rf "$out"
[ "$fails" = 0 ] && echo "PASS  the type check at small, default and large text, at 720, 1180 and 1800 px" || echo "FAIL  text sizes: $fails runs failed"
exit "$fails"
