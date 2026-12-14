#!/bin/bash
# usage: inst.sh <url> <shell> [VAR=val ...] [-- script args]
url=$1; sh=$2; shift 2
envs=(); while [ $# -gt 0 ] && [ "$1" != "--" ]; do envs+=("$1"); shift; done; [ "$1" = "--" ] && shift
mkdir -p /tmp/w /tmp/before; cd /tmp/w
curl -fsSL -o install.sh -w 'http=%{http_code} final=%{url_effective}\n' "$url"; echo "fetch_exit=$?"
echo "size=$(wc -c < install.sh) lines=$(wc -l < install.sh)"; head -n 3 install.sh | cut -c1-200
echo "--hosts"; grep -oE 'https?://[A-Za-z0-9._${}/-]+' install.sh | sort | uniq -c | head -40
echo "--checksum"; grep -nEi 'sha256|sha512|shasum|checksum|gpg|cosign|minisign|signature' install.sh | cut -c1-220 | head -40
echo "--sudo"; grep -nE 'sudo|apt-get|apk add|dnf |yum ' install.sh | cut -c1-200 | head -20
echo "--tools"; grep -nE 'command -v|need_cmd|require_|which |has_cmd|check_cmd' install.sh | cut -c1-200 | head -40
for f in .bashrc .profile .bash_profile .bash_login .zshrc .zprofile .zshenv .kshrc .config/fish/config.fish; do [ -e "$HOME/$f" ] && { mkdir -p "/tmp/before/$(dirname $f)"; cp -a "$HOME/$f" "/tmp/before/$f"; }; done
ls -A "$HOME" > /tmp/before.list; touch /tmp/marker; sleep 1
s=$(date +%s.%N)
env "${envs[@]}" timeout 400 $sh install.sh "$@" </dev/null >/tmp/w/install.log 2>&1; ec=$?
e=$(date +%s.%N)
echo "== INSTALL exit=$ec seconds=$(echo "$e - $s" | bc 2>/dev/null || python3 -c "print(round($e-$s,1))")"
echo "--log tail"; sed 's/\x1b\[[0-9;?]*[a-zA-Z]//g' /tmp/w/install.log | tr '\r' '\n' | grep -v '^\s*$' | tail -n 40 | cut -c1-220
echo "--dotfile diff"
for f in .bashrc .profile .bash_profile .bash_login .zshrc .zprofile .zshenv .kshrc .config/fish/config.fish; do
  if [ -e "$HOME/$f" ] && [ ! -e "/tmp/before/$f" ]; then echo "NEW $f:"; cat "$HOME/$f"; elif [ -e "$HOME/$f" ]; then diff "/tmp/before/$f" "$HOME/$f" >/tmp/d.out || { echo "CHANGED $f:"; cat /tmp/d.out; }; fi; done
echo "--home list diff"; ls -A "$HOME" | diff /tmp/before.list - 
echo "--new top dirs (depth<=3) and sizes"
find "$HOME" -mindepth 1 -maxdepth 3 -newer /tmp/marker -not -path '*/.claude/*' -not -path '*/.cache/*' 2>/dev/null | head -60
echo "--new files total"; find "$HOME" -newer /tmp/marker -type f -not -path "$HOME/.claude/*" -not -name .claude.json -print0 2>/dev/null | du -ch --files0-from=- 2>/dev/null | tail -1
echo "--links in ~/.local/bin"; ls -la "$HOME/.local/bin" 2>/dev/null