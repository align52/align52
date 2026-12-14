#!/bin/sh
# Runs the real start script (core/proto/src/rollout.sh, mounted at /rollout) on a made-up home and checks what it
# removes and what it keeps: older builds no program uses go; the build a running core uses, folders that are links,
# folders without the script's entry link, and everything a link leads to stay; the align52 link is repointed only
# when this script made it. Made-up builds only; the "core" is a copy of sleep and the new build a two-line stand-in.
# Usage (in a throwaway container): sh builds.sh   -> one PASS or FAIL line per check, exit 1 on any FAIL.
set -u
fails=0
check() { if eval "$2"; then echo "PASS $1"; else echo "FAIL $1"; fails=$((fails + 1)); fi; }
hash() { sha256sum < "$1" | cut -d' ' -f1; }

home=/srv/a52dev-home
rm -rf "$home"; mkdir -p "$home"
export HOME="$home"
data="$HOME/.local/share/align52"
new=4.2.0+aaaaaaaaaaaa

# The new build, already published the way the script publishes it, so nothing is uploaded.
printf '#!/bin/sh\necho "stand-in $*"\n' > /tmp/a52dev-standin
d=$(hash /tmp/a52dev-standin)
mkdir -p "$data/bin/$new/$d"; cp /tmp/a52dev-standin "$data/bin/$new/$d/align52"; chmod 755 "$data/bin/$new/$d/align52"
ln -s "$d/align52" "$data/bin/$new/align52"

build() { # build <name> <file>: an older build as the script left it
    bd=$(hash "$2"); mkdir -p "$data/bin/$1/$bd"; cp "$2" "$data/bin/$1/$bd/align52"; chmod 755 "$data/bin/$1/$bd/align52"
    ln -s "$bd/align52" "$data/bin/$1/align52"; echo "$data/bin/$1/$bd/align52"
}
unused=$(build 4.1.0+bbbbbbbbbbbb /tmp/a52dev-standin)
busy=$(build 4.1.5+cccccccccccc /bin/sleep)
"$busy" 300 & core=$!                                   # a core of an older build still serving sessions
mkdir -p "$HOME/keep" "$HOME/keep2"; echo mine > "$HOME/keep/file"; echo mine > "$HOME/keep2/file"
ln -s "$HOME/keep" "$data/bin/4.0.0+dddddddddddd"        # planted: a build folder that is a link
mkdir -p "$data/bin/4.0.1+eeeeeeeeeeee"                  # planted: a build folder leading outside through a link inside
ln -s "../../../../../keep2" "$data/bin/4.0.1+eeeeeeeeeeee/align52"
mkdir -p "$data/bin/4.0.2+ffffffffffff"; echo mine > "$data/bin/4.0.2+ffffffffffff/notes"   # no entry link: not the script's
mkdir -p "$HOME/keep3" "$data/bin/4.0.3+abababababab"; echo mine > "$HOME/keep3/file"     # planted: the script's shape,
ln -s "$HOME/keep3" "$data/bin/4.0.3+abababababab/$d"; ln -s "$d/align52" "$data/bin/4.0.3+abababababab/align52"   # its digest a link out
mkdir -p "$HOME/.local/bin"; ln -s "$unused" "$HOME/.local/bin/align52"   # the link the script made at the first build

out=$(sh -c "$(cat /rollout/rollout.sh)" align52-rollout "$new" "$d" "$d" < /dev/null)
check "the script still starts the new build" '[ "$out" = "$(printf "A52 READY\nstand-in proxy --data $data --mux")" ]'
check "an unused older build is removed" '[ ! -e "$data/bin/4.1.0+bbbbbbbbbbbb" ]'
check "the build a running core uses stays" '[ -x "$busy" ]'
check "the new build stays" '[ -x "$data/bin/$new/$d/align52" ]'
check "a build folder that is a link stays, and so does what it leads to" '[ -L "$data/bin/4.0.0+dddddddddddd" ] && [ "$(cat "$HOME/keep/file")" = mine ]'
check "a folder whose entry leads outside stays, and so does what it leads to" '[ -L "$data/bin/4.0.1+eeeeeeeeeeee/align52" ] && [ "$(cat "$HOME/keep2/file")" = mine ]'
check "a folder without the script's entry link stays" '[ "$(cat "$data/bin/4.0.2+ffffffffffff/notes")" = mine ]'
check "a link inside an unused build is removed as a link; what it leads to stays" '[ ! -e "$data/bin/4.0.3+abababababab" ] && [ "$(cat "$HOME/keep3/file")" = mine ]'
check "the align52 link is repointed to the new build" '[ "$(readlink "$HOME/.local/bin/align52")" = "$data/bin/$new/$d/align52" ]'

kill "$core"; wait "$core" 2>/dev/null
out=$(sh -c "$(cat /rollout/rollout.sh)" align52-rollout "$new" "$d" "$d" < /dev/null)
check "once that core has ended, its build is removed at the next start" '[ ! -e "$data/bin/4.1.5+cccccccccccc" ]'

# A person's own align52 command, and a link of theirs elsewhere, are never replaced.
rm "$HOME/.local/bin/align52"; printf '#!/bin/sh\necho mine\n' > "$HOME/.local/bin/align52"
out=$(sh -c "$(cat /rollout/rollout.sh)" align52-rollout "$new" "$d" "$d" < /dev/null)
check "a person's own align52 command stays as it was" '[ ! -L "$HOME/.local/bin/align52" ] && grep -q mine "$HOME/.local/bin/align52"'
rm "$HOME/.local/bin/align52"; ln -s /usr/bin/true "$HOME/.local/bin/align52"
out=$(sh -c "$(cat /rollout/rollout.sh)" align52-rollout "$new" "$d" "$d" < /dev/null)
check "a link of the person's to another program stays" '[ "$(readlink "$HOME/.local/bin/align52")" = /usr/bin/true ]'

# A data folder reached through a link is left alone entirely.
home2=/srv/a52dev-home2; rm -rf "$home2" /srv/a52dev-elsewhere; mkdir -p "$home2/.local/share" /srv/a52dev-elsewhere/bin
export HOME="$home2"; data2="$HOME/.local/share/align52"
ln -s /srv/a52dev-elsewhere "$data2"
mkdir -p "/srv/a52dev-elsewhere/bin/4.1.0+bbbbbbbbbbbb/$d"; ln -s "$d/align52" "/srv/a52dev-elsewhere/bin/4.1.0+bbbbbbbbbbbb/align52"
mkdir -p "$data2/bin/$new/$d"; cp /tmp/a52dev-standin "$data2/bin/$new/$d/align52"; chmod 755 "$data2/bin/$new/$d/align52"; ln -s "$d/align52" "$data2/bin/$new/align52"
out=$(sh -c "$(cat /rollout/rollout.sh)" align52-rollout "$new" "$d" "$d" < /dev/null)
check "nothing is removed from a data folder reached through a link" '[ -d "/srv/a52dev-elsewhere/bin/4.1.0+bbbbbbbbbbbb" ]'

echo "fails=$fails"
[ "$fails" -eq 0 ]
