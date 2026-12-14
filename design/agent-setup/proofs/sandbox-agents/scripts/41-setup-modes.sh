# Shows question 3: the made-up set-up reaching a sandbox home by copy, read-only mounts, symlinks, CLAUDE_CONFIG_DIR or the plugin seed variable ($1 = mode, $2 = tag).
MODE="$1"; TAG="$2"; D=/poc/bin/ptydrv; F=/fake/home
TRUST='{"hasCompletedOnboarding":true,"projects":{"/work":{"hasTrustDialogAccepted":true}}}'
mkdir -p "$HOME/.local/bin" 2>&1; ln -s /agents/.local/share/claude/versions/* "$HOME/.local/bin/claude"; export PATH="$HOME/.local/bin:$PATH"
echo "## $TAG mode=$MODE uid=$(id -u)"; ls -ld "$HOME" "$HOME/.claude" 2>&1 | sed 's/^/  /'
t0=$(date +%s%N)
case "$MODE" in
  copy) cp -a $F/. "$HOME/"; sed -i 's|"hasCompletedOnboarding": true,|"hasCompletedOnboarding": true, "projects":{"/work":{"hasTrustDialogAccepted":true}},|' "$HOME/.claude.json" ;;
  mounts) echo "$TRUST" > "$HOME/.claude.json" ;;
  symlinks) mkdir -p "$HOME/.claude"; for x in skills commands agents plugins CLAUDE.md; do ln -s $F/.claude/$x "$HOME/.claude/$x"; done; cp $F/.claude/settings.json "$HOME/.claude/"; echo "$TRUST" > "$HOME/.claude.json" ;;
  configdir-ro) export CLAUDE_CONFIG_DIR=/fake/cfgdir ;;
  seed) mkdir -p "$HOME/.claude"; for x in skills commands agents CLAUDE.md; do ln -s $F/.claude/$x "$HOME/.claude/$x"; done; cp $F/.claude/settings.json "$HOME/.claude/"; echo "$TRUST" > "$HOME/.claude.json"; export CLAUDE_CODE_PLUGIN_SEED_DIR=$F/.claude/plugins ;;
esac
echo "prepare_ms=$(( ($(date +%s%N)-t0)/1000000 )) home_kB=$(du -sk "$HOME" | cut -f1)"
r() { n=$1; shift; echo "- $*: $($D /out/raw/$TAG-$n.raw 40000 - -- "$@")"; tr -d '\r' < /out/raw/$TAG-$n.raw | grep -v '^\s*$' | head -${L:-6} | cut -c1-200 | sed 's/^/    /'; }
L=12 r plist claude plugin list
r mcplist claude mcp list
echo "- interface '/made-up': $($D /out/raw/$TAG-tui-slash.raw 13000 7000:2f6d6164652d7570 -- claude)"
echo "- interface '/memory': $($D /out/raw/$TAG-tui-memory.raw 13000 7000:2f6d656d6f7279,1500:0d -- claude)"
echo "- interface '/agents': $($D /out/raw/$TAG-tui-agents.raw 13000 7000:2f6167656e7473,1500:0d -- claude)"
echo "- writes the agent may want:"
r w-mktupd claude plugin marketplace update made-up-market
r w-uninst claude plugin uninstall made-up-two@made-up-market
r w-mcpadd claude mcp add --scope user made-up-second -- true
echo "- home after: kB=$(du -sk "$HOME" | cut -f1)"; find "$HOME" -mindepth 1 -maxdepth 2 | sed "s|$HOME|~|" | sort | tr '\n' ' '; echo
