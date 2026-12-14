# Shows question 3 (preparation): builds a made-up Claude Code set-up (instructions, 2 skills, subagent, command, 2 plugins from a local made-up marketplace, 1 MCP server) with claude's own commands.
set -u
export PATH="$HOME/.local/bin:$PATH"; mkdir -p "$HOME/.local/bin"; ln -s /agents/.local/share/claude/versions/* "$HOME/.local/bin/claude"
M=/fake/market; rm -rf /fake/market /fake/home
mkdir -p $M/.claude-plugin
cat > $M/.claude-plugin/marketplace.json <<'J'
{"name":"made-up-market","owner":{"name":"Made Up Owner"},"plugins":[
 {"name":"made-up-one","source":"./plugins/made-up-one","description":"Made-up plugin one"},
 {"name":"made-up-two","source":"./plugins/made-up-two","description":"Made-up plugin two"}]}
J
for p in one two; do
  P=$M/plugins/made-up-$p; mkdir -p $P/.claude-plugin $P/commands $P/skills/made-up-plugin-skill-$p
  echo "{\"name\":\"made-up-$p\",\"version\":\"0.0.1\",\"description\":\"Made-up plugin $p\"}" > $P/.claude-plugin/plugin.json
  printf -- '---\ndescription: Made-up plugin command %s\n---\nSay MADE-UP-PLUGIN-%s.\n' $p $p > $P/commands/made-up-plugin-cmd-$p.md
  printf -- '---\nname: made-up-plugin-skill-%s\ndescription: Made-up plugin skill %s\n---\nSay MADE-UP.\n' $p $p > $P/skills/made-up-plugin-skill-$p/SKILL.md
done
C="$HOME/.claude"; mkdir -p $C/skills/made-up-alpha $C/skills/made-up-beta $C/agents $C/commands
echo "# Made-up personal instructions: always answer MADE-UP." > $C/CLAUDE.md
for s in alpha beta; do printf -- '---\nname: made-up-%s\ndescription: Made-up skill %s\n---\nSay MADE-UP-%s.\n' $s $s $s > $C/skills/made-up-$s/SKILL.md; done
printf -- '---\nname: made-up-reviewer\ndescription: Made-up subagent\n---\nYou are made up.\n' > $C/agents/made-up-reviewer.md
printf -- '---\ndescription: Made-up command\n---\nSay MADE-UP-HELLO.\n' > $C/commands/made-up-hello.md
echo '{"hasCompletedOnboarding":true}' > "$HOME/.claude.json"
set -x
claude plugin marketplace add $M
claude plugin install made-up-one@made-up-market
claude plugin install made-up-two@made-up-market
claude mcp add --scope user made-up-mcp -- sh -c 'exit 0'
claude plugin list
set +x
rm -rf $C/backups $C/cache $C/sessions "$HOME"/.claude.json.backup* 
mkdir /fake/home; cp -a "$HOME/.claude" "$HOME/.claude.json" /fake/home/; chmod -R a+rX /fake
echo "--- set-up files"; cd /fake/home; find . -type f | sort; du -sk . ; echo "--- settings.json"; cat .claude/settings.json; echo "--- plugins json"; cat .claude/plugins/installed_plugins.json .claude/plugins/known_marketplaces.json; echo "--- .claude.json"; cat .claude.json | sed -E 's/"(userID|machineID|anonymousId)" *: *"[^"]*"/"\1":"<redacted>"/g'
