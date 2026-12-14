set -u
umask 077
export LC_ALL=C
# Removes Align52 from this environment, or with "list" only says what that would remove. It removes only what
# the core made, each entry named here, inside the folder the start script made ($HOME/.local/share/align52), and the
# align52 link when it leads into that folder's builds. A link is never followed or removed in that folder; a worktree
# with work that is kept nowhere else, or whose state cannot be read, stays. One line per path:
#   GO path (list: would go)   GONE path (removed)   KEEP path (worktree with unfinished work)
#   STAY path (not Align52's, or a link)   LEFT path (removing it failed)
mode=$1
data=$2
case $mode in list|apply) ;; *) exit 64;; esac
case $HOME in /*) ;; *) exit 64;; esac
[ "$data" = "$HOME/.local/share/align52" ] || exit 64
[ -d "$data" ] && [ ! -L "$data" ] || exit 65
names="bin core.db core.db-wal core.db-shm core.db-journal core.before-move.db core.lock start.lock core.sock
terminals.lock starts agents agents.json agent-commands.json board-permissions board-outbox.sqlite
board-outbox.sqlite-wal board-outbox.sqlite-shm package-pictures page-runs page-hook-owners shims openers
xdg-settings scrollback relaunch.json shell speech sandbox sandboxes.json chatgpt.json hook-diagnostic.json
hook-diagnostic.lock limits-by-status-line fixture-free-floor .probe"
stays=
say() {
    case $1 in KEEP|STAY|LEFT) stays=1 ;; esac
    printf '%s %s\n' "$1" "$2"
}
gone() { [ ! -e "$1" ] && [ ! -L "$1" ]; }
drop() {
    gone "$1" && return 0
    if [ -L "$1" ]; then say STAY "$1"; return 0; fi
    if [ "$mode" = list ]; then say GO "$1"; return 0; fi
    rm -rf "$1" 2>/dev/null
    if gone "$1"; then say GONE "$1"; else say LEFT "$1"; fi
}
# True when a worktree holds work kept nowhere else: changes not committed, or commits on no branch but Align52's
# own and on no remote. Anything that cannot be read counts as work.
unkept() {
    command -v git >/dev/null 2>&1 || return 0
    changes=$(git -C "$1" status --porcelain --untracked-files=all 2>/dev/null) || return 0
    [ -z "$changes" ] || return 0
    ahead=$(git -C "$1" rev-list -n 1 HEAD --not --exclude='align52/*' --branches --remotes 2>/dev/null) || return 0
    [ -z "$ahead" ] || return 0
    return 1
}
# Sessions were just asked to end: give what still runs in a worktree a few seconds to go.
if [ "$mode" = apply ] && [ -d /proc/self ]; then
    n=0
    while [ "$n" -lt 10 ]; do
        busy=
        for cwd in /proc/[0-9]*/cwd; do
            case $(readlink "$cwd" 2>/dev/null) in "$data"/worktrees/*) busy=1; break ;; esac
        done
        [ -z "$busy" ] && break
        n=$((n + 1))
        sleep 1
    done
fi
wt="$data/worktrees"
if [ -L "$wt" ]; then
    say STAY "$wt"
elif [ -d "$wt" ]; then
    for w in "$wt"/* "$wt"/.[!.]*; do
        gone "$w" && continue
        name=${w##*/}
        case $name in *[!0-9a-f]*) say STAY "$w"; continue ;; esac
        if [ "${#name}" -ne 12 ] || [ -L "$w" ] || [ ! -d "$w" ]; then say STAY "$w"; continue; fi
        if unkept "$w" "$name"; then say KEEP "$w"; continue; fi
        common=$(cd "$w" 2>/dev/null && cd "$(git rev-parse --git-common-dir 2>/dev/null)" 2>/dev/null && pwd -P) || common=
        drop "$w"
        if [ "$mode" = apply ] && [ -n "$common" ]; then git --git-dir="$common" worktree prune 2>/dev/null || :; fi
    done
    if [ "$mode" = apply ] && rmdir "$wt" 2>/dev/null; then say GONE "$wt"; fi
fi
for name in $names; do
    drop "$data/$name"
done
for entry in "$data"/* "$data"/.[!.]*; do
    gone "$entry" && continue
    case " $(printf '%s' "$names" | tr '\n' ' ') worktrees " in *" ${entry##*/} "*) continue ;; esac
    say STAY "$entry"
done
# The align52 command, when it is the start script's link into these builds.
link="$HOME/.local/bin/align52"
if [ -L "$link" ]; then
    real=$(CDPATH= cd -P "$data" && pwd -P)
    case $(readlink "$link") in
        "$data"/bin/*|"$real"/bin/*)
            if [ "$mode" = list ]; then
                say GO "$link"
            elif rm -f "$link" 2>/dev/null && gone "$link"; then
                say GONE "$link"
            else
                say LEFT "$link"
            fi
            ;;
    esac
fi
if [ "$mode" = apply ]; then
    if rmdir "$data" 2>/dev/null; then say GONE "$data"; else say STAY "$data"; fi
elif [ -z "$stays" ]; then
    say GO "$data"
fi
exit 0
