#!/bin/sh
# claude-apply.sh <bundle-dir> [config-dir]   (POSIX sh + jq)
# Copies the files of a bundle into a Claude Code config directory and keeps an ownership
# manifest (<config-dir>/.a52-manifest.json) of what THIS TOOL wrote, with SHA-256 hashes.
# A file is overwritten only when its current content is exactly what the tool wrote last
# time. Anything else is left alone and reported. Prints one JSON document.
#   state           meaning                                             action
#   new             not there, never written by the tool                write
#   unchanged       there == bundle                                     none (recorded)
#   changed_here    there == what the tool wrote, bundle is newer       overwrite
#   changed_there   there != what the tool wrote, bundle not changed    keep
#   conflict        changed on both sides                               keep, incoming saved as <file>.incoming
#   unmanaged       there, but the tool never wrote it                  keep, incoming saved as <file>.incoming
#   deleted_there   the tool wrote it, the person removed it            keep absent
set -u
B=${1:?bundle dir}; CFG=${2:-${CLAUDE_CONFIG_DIR:-$HOME/.claude}}
M="$CFG/.a52-manifest.json"
sha() { if command -v sha256sum >/dev/null 2>&1; then sha256sum < "$1" | cut -d' ' -f1; else shasum -a 256 < "$1" | cut -d' ' -f1; fi; }
mkdir -p "$CFG"
jq -e '.files|type=="object"' "$M" >/dev/null 2>&1 || echo '{"schema":1,"files":{}}' > "$M"
R=$(mktemp); : > "$R"
record() { jq --arg p "$1" --arg h "$2" --arg t "$(date -u +%Y-%m-%dT%H:%M:%SZ)" '.files[$p]={sha256:$h,written_at:$t}' "$M" > "$M.tmp" && mv "$M.tmp" "$M"; }
put() { mkdir -p "$(dirname "$CFG/$1")" && cp "$B/$1" "$CFG/$1.a52tmp" && mv "$CFG/$1.a52tmp" "$CFG/$1"; }
( cd "$B" && find . -type f | sed 's#^\./##' | LC_ALL=C sort ) | while IFS= read -r f; do
  new=$(sha "$B/$f")
  if [ -f "$CFG/$f" ]; then cur=$(sha "$CFG/$f"); else cur=""; fi
  rec=$(jq -r --arg p "$f" '.files[$p].sha256 // ""' "$M")
  if   [ -z "$cur" ] && [ -z "$rec" ]; then state=new;           action=written;   put "$f"; record "$f" "$new"
  elif [ -z "$cur" ];                  then state=deleted_there; action=kept_absent
  elif [ "$cur" = "$new" ];            then state=unchanged;     action=none;      [ "$rec" = "$new" ] || record "$f" "$new"
  elif [ -z "$rec" ];                  then state=unmanaged;     action=kept;      cp "$B/$f" "$CFG/$f.incoming"
  elif [ "$cur" = "$rec" ];            then state=changed_here;  action=overwritten; put "$f"; record "$f" "$new"
  elif [ "$new" = "$rec" ];            then state=changed_there; action=kept
  else                                      state=conflict;      action=kept;      cp "$B/$f" "$CFG/$f.incoming"
  fi
  printf '%s\t%s\t%s\n' "$f" "$state" "$action" >> "$R"
done
jq -Rn '[inputs|split("\t")|{path:.[0],state:.[1],action:.[2]}] | {applied:(map(select(.action=="written" or .action=="overwritten"))|length), kept:(map(select(.action|startswith("kept")))|length), results:.}' "$R"
rm -f "$R"
