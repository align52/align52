#!/bin/sh
# Read from stdin by wsl.exe --exec sh -s. All mutations require a private
# marker or an atomically created directory. Never source the person's profile.
set -eu
umask 077
action=$1
shift
case "$action" in
  prereq)
    command -v git >/dev/null || { echo missing-git; exit 1; }
    for agent in claude codex; do
      for path in "$(command -v "$agent" || :)" "$HOME/.local/bin/$agent" "$HOME/.npm-global/bin/$agent"; do
        if [ -f "$path" ] && [ -x "$path" ]; then
          printf '%s\n%s\n' "$agent" "$path"; exit 0
        fi
      done
    done
    echo missing-agent; exit 1;;
  allocate)
    marker=$1; parent=${2:-"$HOME"}
    case "$marker" in ''|*[!0-9a-f]*) exit 64;; esac
    [ "${#marker}" = 32 ]
    area=$(mktemp -d "$parent/.align52-wsl-proof.XXXXXXXX")
    if ! printf '%s\n' "$marker" > "$area/.proof-owner"; then rmdir "$area"; exit 1; fi
    printf '%s\n' "$area"; exit;;
esac
area=$1
marker=$2
shift 2
case "${area##*/}" in .align52-wsl-proof.????????) ;; *) exit 64;; esac
case "$marker" in ''|*[!0-9a-f]*) exit 64;; esac
[ "${#marker}" = 32 ] && [ -d "$area" ] && [ ! -L "$area" ]
[ "$(cat "$area/.proof-owner")" = "$marker" ]
case "$action" in
  prepare)
    [ "$(ls -A "$area")" = '.proof-owner' ]
    agent=$1; binary=$2
    case "$agent" in claude|codex) ;; *) exit 64;; esac
    case "$binary" in /*) [ -x "$binary" ];; *) exit 64;; esac
    mkdir "$area/bin"
    printf '%s\n' "$binary" > "$area/provider"
    # Same login marker for the shell selected by the distribution.
    for profile in .profile .bash_profile .zprofile; do
      printf '%s\n' 'export A52_WSL_PROFILE=present' 'export PATH="$HOME/bin:$PATH"' > "$area/$profile"
    done
    mkdir -p "$area/.config/fish"
    printf '%s\n' 'set -gx A52_WSL_PROFILE present' 'set -gx PATH $HOME/bin $PATH' > "$area/.config/fish/config.fish"
    # Claude Code asks a new home for a theme before anything else. The proof starts at the
    # folder's trust question, as in a home where the agent has run before.
    [ "$agent" != claude ] || printf '%s\n' '{"hasCompletedOnboarding":true,"theme":"dark"}' > "$area/.claude.json"
    cat > "$area/bin/$agent" <<'WRAPPER'
#!/bin/sh
set -eu
real=$(cat "$HOME/provider")
case " $* " in
  *" --version "*|*" app-server "*) ;;
  # This home holds no sign-in, and the app starts no agent it knows is signed out. Answer
  # nothing, as an agent that cannot read its credential store, so the command starts.
  *" login status "*|*" auth status "*) exit 1;;
  *) if [ "${A52_WSL_REMOTE-}" = present ]; then
       test "${A52_WSL_PROFILE-}" = present && test -z "${A52_WSL_LAPTOP+x}" || exit 74
       if [ -t 0 ]; then
         device=$(tty)
         if [ -c "$device" ] && [ "$(stat -c %u "$device")" = "$(id -u)" ]; then
           stat -c %a "$device" > "$HOME/agent-tty"
         fi
       fi
       echo reached > "$HOME/agent-start"
     fi;;
esac
exec "$real" "$@"
WRAPPER
    chmod 700 "$area/bin/$agent"
    ;;
  verify-home) [ "$HOME" = "$area" ] && printf 'isolated\n';;
  verify-login)
    shell=${SHELL:-/bin/sh}
    # A distribution's profile may greet a new home first. The answer is the last line.
    actual=$("$shell" -l -i -c 'printf "\nA52LOGIN %s:%s" "$HOME" "$A52_WSL_PROFILE"' | tail -n 1)
    [ "$actual" = "A52LOGIN $area:present" ] && echo isolated;;
  hold-rollout)
    data="$area/.local/share/align52"
    [ -d "$data" ] && [ ! -e "$area/.proof-core" ]
    mv "$data" "$area/.proof-core"
    printf '%s\n' "$marker" > "$data";;
  release-rollout)
    data="$area/.local/share/align52"
    [ -d "$area/.proof-core" ] && [ -f "$data" ] && [ "$(cat "$data")" = "$marker" ]
    rm -- "$data"; mv "$area/.proof-core" "$data";;
  clone)
    export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
    git clone -q -- "$1" "$area/$2"
    git -C "$area/$2" remote set-url origin "https://example.invalid/$marker.git";;
  agent-tty) cat "$area/agent-tty";;
  marked) test "$(cat "$area/agent-start" 2>/dev/null)" = reached && echo reached;;
  binary)
    # Device/inode/time together distinguish reuse from a second installation.
    set -- "$area"/.local/share/align52/bin/*/*/align52
    [ "$#" = 1 ] && [ -f "$1" ] && stat -c '%d:%i:%Z:%s' "$1";;
  cleanup) rm -rf -- "$area";;
  *) exit 64;;
esac
exit 0
