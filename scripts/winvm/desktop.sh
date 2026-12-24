#!/bin/bash
# The desktop round on the tower: what README.md, "At the desktop", asks for and a script can
# do, run unattended in the test account's signed-in desktop once its owner has switched the
# screen to that account. It builds the app at the commit (host.sh --tower), has desktop.ps1 run
# there through the tower's desktop helper, and fetches the results and the pictures of the
# app's own window into a folder outside the repository.
#   scripts/winvm/desktop.sh [ref] [--out DIR] [--no-build] [--rows 3,14]
#   scripts/winvm/desktop.sh --dry-run    over SSH alone: says what each row would do, starts nothing,
#                                         and fetches that as the round's results would be fetched
# --rows runs those rows alone (with 4, name + too: it ends the app rows 4 to 12 share). The round makes no sound
# (desktop.ps1 says how).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
ref='' out='' build=1 dry=0 rows=''
usage() { echo 'usage: desktop.sh [ref] [--out DIR] [--no-build] [--rows 3,14] [--dry-run]' >&2; exit 2; }
while (($#)); do
  case $1 in
    --out) [[ $# -ge 2 ]] || usage; out=$2; shift ;;
    --rows) [[ $# -ge 2 && $2 =~ ^[0-9+,]+$ ]] || usage; rows=$2; shift ;;
    --no-build) build=0 ;;
    --dry-run) dry=1 ;;
    -*) usage ;;
    *) [[ -z $ref ]] || usage; ref=$1 ;;
  esac
  shift
done
tower_host=${ALIGN52_TOWER_HOST:?Set ALIGN52_TOWER_HOST to the hardware SSH alias}
win_root=${ALIGN52_WIN_ROOT:-'C:\test-work'}
win_root_posix=${win_root//\\//}
script="${win_root}\checkout\scripts\winvm\desktop.ps1"
stamp=$(date +%Y%m%d-%H%M%S)
out=${out:-${TMPDIR:-/tmp}/align52-desktop-round}
run="pwsh -NoProfile -File $script -Root $win_root -Out ${win_root}\desktop-rounds\$stamp${rows:+ -Only ${rows//,/:}}"
status=0
if ((dry)); then
  # The checkout's copy, as the round would run it: of the commit last built or tested there.
  ssh -T -o BatchMode=yes "$tower_host" "$run -DryRun" || status=$?
elif ((build)); then
  # One job builds and then runs the round, holding the checkout throughout: other worktrees send jobs there too.
  "$here/host.sh" ${ref:+"$ref"} --tower --desktop "$stamp" ${rows:+--rows "$rows"} || status=$?
else
  ssh -T -o BatchMode=yes "$tower_host" "${win_root}\desk.ps1 -TimeoutSeconds 2400 -CommandLine '$run'" || status=$?
fi
mkdir -p "$out"
scp -q -r "${tower_host}:${win_root_posix}/desktop-rounds/$stamp" "$out/" || echo "Nothing to fetch from the tower's desktop-rounds\\$stamp" >&2
echo "Results and pictures: $out/$stamp"
exit $status
