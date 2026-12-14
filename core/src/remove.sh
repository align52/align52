set -u
umask 077
export LC_ALL=C
# git looks only at the worktree it is asked about: never at a repository the environment names, nor one above it.
unset CDPATH GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
unset GIT_NAMESPACE GIT_CONFIG_PARAMETERS GIT_CONFIG_COUNT GIT_DISCOVERY_ACROSS_FILESYSTEM
# Removes Align52 from this environment, or with "list" only says what that would remove. It removes only what
# the core made, each entry named here, inside the folder the start script made ($HOME/.local/share/align52), and the
# align52 link when it leads into that folder's builds. A link is never followed or removed in that folder, nothing
# with a file system mounted in it is removed, and a worktree stays unless it is plainly one of the core's worktrees
# of a repository outside this folder with nothing in it kept nowhere else. One line per path:
#   GO path (list: would go)   GONE path (removed)   KEEP path (worktree with unfinished work)
#   STAY path (not Align52's, or a link)   LEFT path (removing it failed)
mode=$1
data=$2
case $mode in list|apply) ;; *) exit 64;; esac
case $HOME in /*) ;; *) exit 64;; esac
[ "$data" = "$HOME/.local/share/align52" ] || exit 64
[ -d "$data" ] && [ ! -L "$data" ] || exit 65
real=$(cd -P "$data" 2>/dev/null && pwd -P) || exit 65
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
# True when a file system is mounted at the physical path $1 or below it: removing it would reach into that.
mounted() {
    [ -r /proc/self/mountinfo ] || return 1
    esc=$(printf '%s\n' "$1" | sed 's/\\/\\134/g; s/ /\\040/g; s/	/\\011/g')
    while read -r _ _ _ _ at _; do
        case $at in "$esc"|"$esc"/*) return 0 ;; esac
    done < /proc/self/mountinfo
    return 1
}
drop() {
    gone "$1" && return 0
    if [ -L "$1" ] || mounted "$real/${1##*/}"; then say STAY "$1"; return 0; fi
    if [ "$mode" = list ]; then say GO "$1"; return 0; fi
    rm -rf "$1" 2>/dev/null
    if gone "$1"; then say GONE "$1"; else say LEFT "$1"; fi
}
# True when $1 is a socket this computer's connections listen on: r- and 32 hex digits, made by the core's proxy.
socket() {
    sock=${1##*/}
    case $sock in r-*) sock=${sock#r-} ;; *) return 1 ;; esac
    [ -S "$1" ] && [ ! -L "$1" ] && [ "${#sock}" -eq 32 ] || return 1
    case $sock in *[!0-9a-f]*) return 1 ;; esac
    return 0
}
# True when a program still runs in the folder $1 (physical path).
busy() {
    [ -d /proc/self ] || return 1
    for cwd in /proc/[0-9]*/cwd; do
        case $(readlink "$cwd" 2>/dev/null) in "$1"|"$1"/*) return 0 ;; esac
    done
    return 1
}
# True unless the folder $1 is plainly one of the core's worktrees, of a repository outside this folder, holding nothing
# that is kept nowhere else. Work: changes not committed, files untracked or ignored, submodules, commits on no branch
# but Align52's own and on no remote. Anything that cannot be read for certain counts as work. Sets $here (its
# physical path) and $common (its repository's git folder).
unkept() {
    here=$(cd -P "$1" 2>/dev/null && pwd -P) || return 0
    common=
    command -v git >/dev/null 2>&1 || return 0
    # A linked worktree has a .git file; a folder of its own (.git a folder, a link, or none) is not one to remove.
    [ -f "$1/.git" ] && [ ! -L "$1/.git" ] || return 0
    [ ! -e "$1/.gitmodules" ] || return 0
    top=$(cd "$here" && git rev-parse --show-toplevel 2>/dev/null) || return 0
    [ "$top" = "$here" ] || return 0
    own=$(cd "$here" && cd -P "$(git rev-parse --git-dir 2>/dev/null)" 2>/dev/null && pwd -P) || return 0
    common=$(cd "$here" && cd -P "$(git rev-parse --git-common-dir 2>/dev/null)" 2>/dev/null && pwd -P) || return 0
    [ "${own%/worktrees/*}" = "$common" ] && [ "$own" != "$common" ] || return 0
    case $common/ in "$real"/*|"$data"/*) return 0 ;; esac
    changes=$(git -C "$here" status --porcelain --untracked-files=all --ignored --ignore-submodules=none 2>/dev/null) ||
        return 0
    [ -z "$changes" ] || return 0
    ahead=$(git -C "$here" rev-list -n 1 HEAD --not --exclude='align52/*' --branches --remotes 2>/dev/null) || return 0
    [ -z "$ahead" ] || return 0
    return 1
}
# Sessions were just asked to end: give what still runs in a worktree a few seconds to go. A worktree something still
# runs in afterwards stays, since it may still write there.
if [ "$mode" = apply ]; then
    n=0
    while [ "$n" -lt 10 ] && busy "$real/worktrees"; do
        n=$((n + 1))
        sleep 1
    done
fi
wt="$data/worktrees"
GIT_CEILING_DIRECTORIES="$real/worktrees"
export GIT_CEILING_DIRECTORIES
if [ -L "$wt" ]; then
    say STAY "$wt"
elif [ -d "$wt" ]; then
    for w in "$wt"/* "$wt"/.[!.]*; do
        gone "$w" && continue
        name=${w##*/}
        case $name in *[!0-9a-f]*) say STAY "$w"; continue ;; esac
        if [ "${#name}" -ne 12 ] || [ -L "$w" ] || [ ! -d "$w" ]; then say STAY "$w"; continue; fi
        if unkept "$w" || mounted "$here" || { [ "$mode" = apply ] && busy "$here"; }; then
            say KEEP "$w"
            continue
        fi
        if [ "$mode" = list ]; then say GO "$w"; continue; fi
        # git removes the worktree and its own record in the repository, and nothing else there; it refuses one
        # that is locked or has changed since.
        git --git-dir="$common" worktree remove "$here" >/dev/null 2>&1
        if gone "$w"; then say GONE "$w"; else say LEFT "$w"; fi
    done
    if [ "$mode" = apply ] && rmdir "$wt" 2>/dev/null; then say GONE "$wt"; fi
fi
for name in $names; do
    drop "$data/$name"
done
for entry in "$data"/r-*; do
    socket "$entry" || continue
    if [ "$mode" = list ]; then
        say GO "$entry"
    elif rm -f "$entry" 2>/dev/null && gone "$entry"; then
        say GONE "$entry"
    else
        say LEFT "$entry"
    fi
done
for entry in "$data"/* "$data"/.[!.]*; do
    gone "$entry" && continue
    case " $(printf '%s' "$names" | tr '\n' ' ') worktrees " in *" ${entry##*/} "*) continue ;; esac
    socket "$entry" && continue
    say STAY "$entry"
done
# The align52 command, when it is the start script's link into these builds.
link="$HOME/.local/bin/align52"
if [ -L "$link" ]; then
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
