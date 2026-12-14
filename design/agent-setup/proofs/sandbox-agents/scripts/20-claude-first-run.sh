# Shows questions 2 and 4: what Claude Code asks in a fresh home before the prompt; presses Enter 0..$2 times, each in a new home, seeded by mode $3.
TAG="$1"; MAX="$2"; SEED="${3:-none}"; D=/poc/bin/ptydrv
BIN=$(ls /agents/.local/share/claude/versions/* | head -1)
for n in $(seq 0 "$MAX"); do
  export HOME=/var/tmp/home-$n; mkdir -p "$HOME/.local/bin"; ln -s "$BIN" "$HOME/.local/bin/claude"
  [ -f "/poc/seeds/$SEED.json" ] && cp "/poc/seeds/$SEED.json" "$HOME/.claude.json"
  [ -f "/poc/seeds/$SEED.settings.json" ] && { mkdir -p "$HOME/.claude"; cp "/poc/seeds/$SEED.settings.json" "$HOME/.claude/settings.json"; }
  steps=-; i=0; while [ $i -lt $n ]; do if [ "$steps" = - ]; then steps="6000:0d"; else steps="$steps,3500:0d"; fi; i=$((i+1)); done
  echo "$TAG enters=$n $("$D" /out/raw/$TAG-e$n.raw $((10000 + n*3500)) "$steps" -- "$HOME/.local/bin/claude")"
done
echo "--- ~/.claude.json keys after the last run"; tr ',' '\n' < "$HOME/.claude.json" | grep -oE '"[A-Za-z]+" *:' | sort -u | tr '\n' ' '; echo
