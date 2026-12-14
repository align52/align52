#!/bin/sh
# Runs the real removal script (core/src/remove.sh, mounted at /core) on a made-up home and checks what "Remove
# Align52 from {environment}" removes and what stays: the core's own entries and its connection's socket go; a
# worktree with changes not committed, with only an ignored file, with a commit on no other branch, one whose state
# cannot be read, one that is a repository of its own and one something still runs in stay; another worktree's record
# in the person's repository stays; links, what they lead to, files Align52 did not make and what is on a file system
# mounted inside stay; "list" removes nothing; a data folder that is a link is refused.
# Made-up builds, repositories and names only. Usage, in a throwaway container with git and perl:
#   docker run --rm --tmpfs /srv/a52dev-remove5/.local/share/align52/package-pictures/mnt \
#     -v <checkout>/core/src:/core:ro -v <checkout>/design/agent-setup/proofs/envlife:/proof:ro rust:bookworm sh /proof/remove.sh
set -u
fails=0
check() { if eval "$2"; then echo "PASS $1"; else echo "FAIL $1"; fails=$((fails + 1)); fi; }
script=$(cat /core/remove.sh)
run() { sh -c "$script" align52-remove "$1" "$HOME/.local/share/align52"; }
export GIT_AUTHOR_NAME=Ada GIT_AUTHOR_EMAIL=ada@example.com GIT_COMMITTER_NAME=Ada GIT_COMMITTER_EMAIL=ada@example.com
export HOME=/srv/a52dev-remove
rm -rf "$HOME"; mkdir -p "$HOME"
data="$HOME/.local/share/align52"
mkdir -p "$data/bin/4.2.0+aaaaaaaaaaaa/0000" "$data/agents" "$data/shims" "$data/scrollback" "$data/worktrees"
echo db > "$data/core.db"; echo x > "$data/core.lock"; echo '{}' > "$data/agents.json"
ln -s "0000/align52" "$data/bin/4.2.0+aaaaaaaaaaaa/align52"; echo bin > "$data/bin/4.2.0+aaaaaaaaaaaa/0000/align52"
mkdir -p "$HOME/.local/bin"; ln -s "$data/bin/4.2.0+aaaaaaaaaaaa/0000/align52" "$HOME/.local/bin/align52"
# The person's repository and the worktrees the core made of it.
repo="$HOME/project"; git init -q -b main "$repo"; echo one > "$repo/a.txt"; echo .env > "$repo/.gitignore"
git -C "$repo" add a.txt .gitignore; git -C "$repo" commit -qm one
git -C "$repo" worktree add -q -b align52/aaaaaaaaaaa1 "$data/worktrees/aaaaaaaaaaa1" main      # nothing unkept: goes
git -C "$repo" worktree add -q -b align52/aaaaaaaaaaa2 "$data/worktrees/aaaaaaaaaaa2" main      # changes not committed
echo work > "$data/worktrees/aaaaaaaaaaa2/b.txt"
git -C "$repo" worktree add -q -b align52/aaaaaaaaaaa3 "$data/worktrees/aaaaaaaaaaa3" main      # a commit on no other branch
echo more > "$data/worktrees/aaaaaaaaaaa3/c.txt"; git -C "$data/worktrees/aaaaaaaaaaa3" add c.txt; git -C "$data/worktrees/aaaaaaaaaaa3" commit -qm more
mkdir -p "$data/worktrees/aaaaaaaaaaa4"; echo unreadable > "$data/worktrees/aaaaaaaaaaa4/d.txt"   # state cannot be read
git -C "$repo" worktree add -q -b align52/aaaaaaaaaaa5 "$data/worktrees/aaaaaaaaaaa5" main      # only an ignored file
echo secret > "$data/worktrees/aaaaaaaaaaa5/.env"
git clone -q "$repo" "$data/worktrees/aaaaaaaaaaa6"                                             # a repository of its own
git -C "$data/worktrees/aaaaaaaaaaa6" checkout -q -b feature; echo f > "$data/worktrees/aaaaaaaaaaa6/f.txt"
git -C "$data/worktrees/aaaaaaaaaaa6" add f.txt; git -C "$data/worktrees/aaaaaaaaaaa6" commit -qm feature
git -C "$data/worktrees/aaaaaaaaaaa6" checkout -q main
git -C "$repo" worktree add -q -b align52/aaaaaaaaaaa7 "$data/worktrees/aaaaaaaaaaa7" main      # something still runs in it
git -C "$repo" worktree add -q -b align52/aaaaaaaaaaa8 "$data/worktrees/aaaaaaaaaaa8" main      # an empty commit of its own
git -C "$data/worktrees/aaaaaaaaaaa8" commit -q --allow-empty -m empty
# Another worktree of the person's, on a drive not there now: its record in the repository is the person's.
git -C "$repo" worktree add -q -b usb "$HOME/usb" main; rm -rf "$HOME/usb"
# Planted: links in the core's folder, and files it did not make.
mkdir -p "$HOME/precious" "$HOME/precious2"; echo mine > "$HOME/precious/file"; echo mine > "$HOME/precious2/file"
ln -s "$HOME/precious" "$data/worktrees/bbbbbbbbbbbb"
ln -s "$HOME/precious2" "$data/speech"
echo mine > "$data/notes.txt"
ln -s "$HOME/precious" "$data/shims/out"

before=$(find "$HOME" | sort | md5sum)
listed=$(run list)
check "list removes nothing" '[ "$(find "$HOME" | sort | md5sum)" = "$before" ]'
check "list names the builds and the database" 'printf "%s\n" "$listed" | grep -qx "GO $data/bin" && printf "%s\n" "$listed" | grep -qx "GO $data/core.db"'
check "list names the worktree with nothing unkept" 'printf "%s\n" "$listed" | grep -qx "GO $data/worktrees/aaaaaaaaaaa1"'
check "list keeps the six worktrees with work" '[ "$(printf "%s\n" "$listed" | grep -c "^KEEP ")" -eq 6 ]'
check "list says the data folder stays" '! printf "%s\n" "$listed" | grep -qx "GO $data"'

sh -c 'cd "$1" && exec sleep 40' busy "$data/worktrees/aaaaaaaaaaa7" & busy=$!
# The environment names another repository for git: the removal must not look at that one instead.
done_=$(export GIT_DIR="$repo/.git"; run apply)
kill "$busy" 2>/dev/null; wait "$busy" 2>/dev/null
check "the builds, database, locks and agents' records are removed" 'for n in bin core.db core.lock agents agents.json shims scrollback; do [ ! -e "$data/$n" ] || exit 1; done'
check "the worktree with nothing unkept is removed and pruned" '[ ! -e "$data/worktrees/aaaaaaaaaaa1" ] && ! git -C "$repo" worktree list | grep -q aaaaaaaaaaa1'
check "the worktree with changes not committed stays with them" '[ "$(cat "$data/worktrees/aaaaaaaaaaa2/b.txt")" = work ]'
check "the worktree with a commit on no other branch stays" '[ "$(cat "$data/worktrees/aaaaaaaaaaa3/c.txt")" = more ]'
check "the worktree whose state cannot be read stays" '[ "$(cat "$data/worktrees/aaaaaaaaaaa4/d.txt")" = unreadable ]'
check "a worktree that is a link stays, and so does what it leads to" '[ -L "$data/worktrees/bbbbbbbbbbbb" ] && [ "$(cat "$HOME/precious/file")" = mine ]'
check "an entry of the core that is a link stays, and so does what it leads to" '[ -L "$data/speech" ] && [ "$(cat "$HOME/precious2/file")" = mine ]'
check "a link inside a removed folder is removed as a link; what it led to stays" '[ "$(cat "$HOME/precious/file")" = mine ]'
check "a file Align52 did not make stays" '[ "$(cat "$data/notes.txt")" = mine ]'
check "the align52 link into the builds is removed" '[ ! -e "$HOME/.local/bin/align52" ] && [ ! -L "$HOME/.local/bin/align52" ]'
check "the repository of the person is untouched" '[ "$(cat "$repo/a.txt")" = one ] && git -C "$repo" rev-parse -q --verify align52/aaaaaaaaaaa3 >/dev/null'
check "the result names what went" 'printf "%s\n" "$done_" | grep -qx "GONE $data/bin" && printf "%s\n" "$done_" | grep -qx "GONE $HOME/.local/bin/align52"'
check "the result names what stays" 'printf "%s\n" "$done_" | grep -qx "KEEP $data/worktrees/aaaaaaaaaaa2" && printf "%s\n" "$done_" | grep -qx "STAY $data/notes.txt" && printf "%s\n" "$done_" | grep -qx "STAY $data"'
check "a worktree whose only change is an ignored file stays with it" '[ "$(cat "$data/worktrees/aaaaaaaaaaa5/.env")" = secret ]'
check "a repository of its own in the worktrees folder stays with its branches" 'git -C "$data/worktrees/aaaaaaaaaaa6" rev-parse -q --verify feature >/dev/null'
check "a worktree something still runs in stays" '[ -f "$data/worktrees/aaaaaaaaaaa7/a.txt" ] && printf "%s\n" "$done_" | grep -qx "KEEP $data/worktrees/aaaaaaaaaaa7"'
check "with GIT_DIR naming another repository a worktree with a commit of its own stays" '[ -f "$data/worktrees/aaaaaaaaaaa8/a.txt" ]'
check "the record of another worktree of the person, on a drive not there, stays" '[ -d "$repo/.git/worktrees/usb" ]'

# With nothing left behind the folder itself goes, the socket of this computer's connection with it; the person's own
# align52 command stays.
export HOME=/srv/a52dev-remove2; rm -rf "$HOME"; data="$HOME/.local/share/align52"
mkdir -p "$data/bin/x" "$HOME/.local/bin"; echo db > "$data/core.db"; printf '#!/bin/sh\necho mine\n' > "$HOME/.local/bin/align52"
sock="$data/r-0123456789abcdef0123456789abcdef"
perl -MIO::Socket::UNIX -e 'IO::Socket::UNIX->new(Type => SOCK_STREAM(), Local => $ARGV[0], Listen => 1) or exit 1' "$sock"
listed=$(run list)
out=$(run apply)
check "the socket of this computer's connection is named and goes" 'printf "%s\n" "$listed" | grep -qx "GO $sock" && printf "%s\n" "$listed" | grep -qx "GO $data" && printf "%s\n" "$out" | grep -qx "GONE $sock"'
check "with nothing to keep the data folder goes" '[ ! -e "$data" ] && printf "%s\n" "$out" | grep -qx "GONE $data"'
check "an align52 command of the person stays" 'grep -q mine "$HOME/.local/bin/align52"'

# A worktrees folder without a .git file inside a home that is itself a clean repository: git must not answer for it.
export HOME=/srv/a52dev-remove4; rm -rf "$HOME"; data="$HOME/.local/share/align52"
mkdir -p "$data/worktrees/cccccccccccc"; echo mine > "$data/worktrees/cccccccccccc/notes.txt"
git init -q -b main "$HOME"; printf '*\n' > "$HOME/.gitignore"; git -C "$HOME" add -f .gitignore; git -C "$HOME" commit -qm dotfiles
run apply > /dev/null
check "a worktree folder git cannot read stays even inside a home that is a repository" '[ "$(cat "$data/worktrees/cccccccccccc/notes.txt")" = mine ]'

# A file system mounted inside one of the core's entries (docker run --tmpfs, see the usage line): nothing in it goes.
export HOME=/srv/a52dev-remove5; data="$HOME/.local/share/align52"
check "the proof runs with a file system mounted in the core's folder" 'grep -q " $data/package-pictures/mnt " /proc/self/mountinfo'
mkdir -p "$data/bin"; echo mine > "$data/package-pictures/mnt/file"
out=$(run apply)
check "an entry with a file system mounted in it stays, and so does what is on it" '[ "$(cat "$data/package-pictures/mnt/file")" = mine ] && printf "%s\n" "$out" | grep -qx "STAY $data/package-pictures"'

# A data folder that is a link, or another folder than the one of the start script, is refused whole.
export HOME=/srv/a52dev-remove3; rm -rf "$HOME" /srv/a52dev-elsewhere; mkdir -p "$HOME/.local/share" /srv/a52dev-elsewhere/bin
ln -s /srv/a52dev-elsewhere "$HOME/.local/share/align52"
sh -c "$script" align52-remove apply "$HOME/.local/share/align52" > /dev/null; code=$?
check "a data folder that is a link is refused and nothing goes" '[ "$code" -ne 0 ] && [ -d /srv/a52dev-elsewhere/bin ]'
sh -c "$script" align52-remove apply /srv/a52dev-elsewhere > /dev/null; code=$?
check "another folder than the one of the start script is refused" '[ "$code" -eq 64 ] && [ -d /srv/a52dev-elsewhere/bin ]'

echo "fails=$fails"
[ "$fails" -eq 0 ]
