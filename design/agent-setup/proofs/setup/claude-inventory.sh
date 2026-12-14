#!/bin/sh
# claude-inventory.sh - print ONE JSON document describing this machine's Claude Code setup.
# POSIX sh + jq. Never prints a secret: header/env VALUES, args and full URLs appear only as
# a short hash ("h:xxxxxxxx") or, with INV_SECRET_MODE=set, as "set".
#   INV_LIMIT=4          seconds allowed per CLI command
#   INV_MCP_LIST=1       also time `claude mcp list` (it STARTS stdio servers and touches the network)
#   INV_SECRET_MODE=set  do not even emit hashes of secret values
set -u
LIMIT="${INV_LIMIT:-4}"
SECRET_MODE="${INV_SECRET_MODE:-hash}"
WITH_MCP_LIST="${INV_MCP_LIST:-0}"
CLAUDE_BIN="${CLAUDE_BIN:-claude}"
CFG="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
if [ -n "${CLAUDE_CONFIG_DIR:-}" ]; then GJ="$CLAUDE_CONFIG_DIR/.claude.json"; else GJ="$HOME/.claude.json"; fi
T=$(mktemp -d) || exit 1
trap 'rm -rf "$T"' EXIT INT TERM
TAB=$(printf '\t')

sha() { if command -v sha256sum >/dev/null 2>&1; then sha256sum | cut -d' ' -f1; else shasum -a 256 | cut -d' ' -f1; fi; }
short() { if [ "$SECRET_MODE" = set ]; then printf 'set'; else printf 'h:%s' "$(printf '%s' "$1" | sha | cut -c1-8)"; fi; }
now() { n=$(date +%s%N); case "$n" in *N) n="$(date +%s)000000000" ;; esac; printf '%s' "$n"; }

: > "$T/timings"
run() {
  n=$1; shift; s=$(now)
  if command -v timeout >/dev/null 2>&1; then timeout "$LIMIT" "$@" > "$T/$n.out" 2> "$T/$n.err" < /dev/null
  else "$@" > "$T/$n.out" 2> "$T/$n.err" < /dev/null; fi
  rc=$?; e=$(now); ms=$(( (e - s) / 1000000 ))
  to=false; [ "$rc" = 124 ] && to=true
  printf '%s\t%s\t%s\t%s\n' "$n" "$ms" "$rc" "$to" >> "$T/timings"
}

# ---- CLI commands (each timed, each limited) ----
run version "$CLAUDE_BIN" --version
run auth "$CLAUDE_BIN" auth status --json
run plugins "$CLAUDE_BIN" plugin list --json
run marketplaces "$CLAUDE_BIN" plugin marketplace list --json
[ "$WITH_MCP_LIST" = 1 ] && run mcp_list "$CLAUDE_BIN" mcp list

jq -Rn --arg limit "$LIMIT" '[inputs|split("\t")|{command:.[0],ms:(.[1]|tonumber),rc:(.[2]|tonumber),timed_out:(.[3]=="true"),fits_limit:((.[3]!="true") and ((.[1]|tonumber) < (($limit|tonumber)*1000)))}]' "$T/timings" > "$T/timings.json"

VERSION=$(sed -n '1s/^\([0-9][0-9A-Za-z.+-]*\).*/\1/p' "$T/version.out")

# ---- sign-in: state and method only ----
if jq -e 'type=="object"' "$T/auth.out" >/dev/null 2>&1; then
  jq '{signed_in:(.loggedIn==true),method:(.authMethod//"unknown"),provider:(.apiProvider//null),source:"cli"}' "$T/auth.out" > "$T/auth.json"
else echo '{"signed_in":null,"method":"unknown","provider":null,"source":"unavailable"}' > "$T/auth.json"; fi

# ---- settings.json: keys, per-key hash, declared plugins/marketplaces (names only) ----
S="$CFG/settings.json"
if jq -e 'type=="object"' "$S" >/dev/null 2>&1; then
  jq -r 'def canon: walk(if type=="object" then to_entries|sort_by(.key)|from_entries else . end);
         to_entries[]|[.key,(.value|canon|tojson|@base64)]|@tsv' "$S" |
  while IFS="$TAB" read -r k v; do printf '%s\t%s\n' "$k" "$(printf '%s' "$v" | sha | cut -c1-12)"; done > "$T/skeys.tsv"
  jq -Rn '[inputs|split("\t")|{key:.[0],value:.[1]}]|from_entries' "$T/skeys.tsv" > "$T/skeys.json"
  jq --slurpfile kh "$T/skeys.json" '{present:true,keys:(keys),key_hashes:$kh[0],
      env_names:((.env//{})|keys),
      enabledPlugins:(.enabledPlugins//{}),
      extraKnownMarketplaces:((.extraKnownMarketplaces//{})|keys)}' "$S" > "$T/settings.json"
else echo '{"present":false,"keys":[],"key_hashes":{},"env_names":[],"enabledPlugins":{},"extraKnownMarketplaces":[]}' > "$T/settings.json"; fi

# ---- plugins: CLI JSON if it answered, files otherwise ----
IP="$CFG/plugins/installed_plugins.json"
if jq -e 'type=="array"' "$T/plugins.out" >/dev/null 2>&1; then
  jq -r '.[]|select(.installPath)|[.id,.installPath]|@tsv' "$T/plugins.out" |
  while IFS="$TAB" read -r id p; do if [ -d "$p" ]; then ok=true; else ok=false; fi; printf '%s\t%s\n' "$id" "$ok"; done > "$T/ppath.tsv"
  jq -Rn '[inputs|split("\t")|{key:.[0],value:(.[1]=="true")}]|from_entries' "$T/ppath.tsv" > "$T/ppath.json"
  jq --slurpfile ok "$T/ppath.json" '{source:"cli",
      installed:[.[]|select(.id|endswith("@builtin")|not)|{id,version,enabled,scope,files_present:($ok[0][.id]//null)}]|sort_by(.id),
      builtin:[.[]|select(.id|endswith("@builtin"))|{id,enabled}]|sort_by(.id)}' "$T/plugins.out" > "$T/plugins.json"
elif jq -e '.plugins|type=="object"' "$IP" >/dev/null 2>&1; then
  jq --slurpfile s "$T/settings.json" '{source:"files",
      installed:[.plugins|to_entries[]|.key as $id|.value[]|{id:$id,version,enabled:($s[0].enabledPlugins[$id]//false),scope,files_present:null}]|sort_by(.id),builtin:[]}' "$IP" > "$T/plugins.json"
else echo '{"source":"unavailable","installed":[],"builtin":[]}' > "$T/plugins.json"; fi

# ---- marketplaces: name + kind + repo or URL host, never a local path ----
KM="$CFG/plugins/known_marketplaces.json"
MPF='def host: if .==null then null else (capture("^(?:[a-z+]+://)?(?:[^@/]*@)?(?<h>[^/:]+)").h // null) end;'
if jq -e 'type=="array"' "$T/marketplaces.out" >/dev/null 2>&1; then
  jq "$MPF"'{source:"cli",list:[.[]|{name,kind:.source,repo:(.repo//null),url_host:(.url|host)}]|sort_by(.name)}' "$T/marketplaces.out" > "$T/mp.json"
elif jq -e 'type=="object"' "$KM" >/dev/null 2>&1; then
  jq "$MPF"'{source:"files",list:[to_entries[]|{name:.key,kind:.value.source.source,repo:(.value.source.repo//null),url_host:(.value.source.url|host)}]|sort_by(.name)}' "$KM" > "$T/mp.json"
else echo '{"source":"unavailable","list":[]}' > "$T/mp.json"; fi

# ---- MCP servers (user scope) from the global JSON: names in clear, values hashed ----
if jq -e 'type=="object"' "$GJ" >/dev/null 2>&1; then
  jq -r '(.mcpServers//{})|to_entries[]|.key as $n|.value as $v|
     ((($v.headers//{})|to_entries[]|[$n,"headers",.key,(.value|tostring|@base64)]),
      (($v.env//{})|to_entries[]|[$n,"env",.key,(.value|tostring|@base64)]),
      [$n,"args_hash","_",(($v.args//[])|tojson|@base64)],
      [$n,"command_hash","_",(($v.command//"")|@base64)],
      [$n,"url_hash","_",(($v.url//"")|@base64)])|@tsv' "$GJ" |
  while IFS="$TAB" read -r n kind name v; do printf '%s\t%s\t%s\t%s\n' "$n" "$kind" "$name" "$(short "$v")"; done > "$T/mcpsec.tsv"
  jq -Rn '[inputs|split("\t")]' "$T/mcpsec.tsv" > "$T/mcpsec.json"
  jq --slurpfile sec "$T/mcpsec.json" '
    def host: if .==null then null else (capture("^(?:[a-z+]+://)?(?:[^@/]*@)?(?<h>[^/:?#]+)").h // null) end;
    def pick($n;$k): [$sec[0][]|select(.[0]==$n and .[1]==$k)|{key:.[2],value:.[3]}]|from_entries;
    def one($n;$k): ([$sec[0][]|select(.[0]==$n and .[1]==$k)|.[3]]|first);
    {mcp:[(.mcpServers//{})|to_entries[]|.key as $n|.value|
        {name:$n,scope:"user",transport:(.type//(if .url then "http" else "stdio" end)),
         command:(if .command then (.command|split("/")|last) else null end),
         command_hash:(if .command then one($n;"command_hash") else null end),
         args_count:((.args//[])|length),args_hash:(if ((.args//[])|length)>0 then one($n;"args_hash") else null end),
         url_host:(.url|host),url_hash:(if .url then one($n;"url_hash") else null end),
         headers:pick($n;"headers"),env:pick($n;"env")}]|sort_by(.name),
     global:{present:true,install_method:(.installMethod//null),auto_updates:.autoUpdates,
        keys:(keys),has_account:(.oauthAccount!=null),has_identity_ids:((.userID!=null) or (.machineID!=null)),
        projects_count:((.projects//{})|length),
        project_scoped_mcp_count:([(.projects//{})[]|(.mcpServers//{})|length]|add//0)}}' "$GJ" > "$T/gj.json"
else echo '{"mcp":[],"global":{"present":false,"install_method":null,"auto_updates":null,"keys":[],"has_account":false,"has_identity_ids":false,"projects_count":0,"project_scoped_mcp_count":0}}' > "$T/gj.json"; fi

# ---- plain files: SHA-256 each ----
( cd "$CFG" 2>/dev/null || exit 0
  for f in settings.json CLAUDE.md keybindings.json; do [ -f "$f" ] && printf '%s\n' "$f"; done
  for d in skills agents commands output-styles; do [ -d "$d" ] && find -L "$d" -type f | LC_ALL=C sort; done
) | while IFS= read -r f; do printf '%s\t%s\n' "$f" "$(sha < "$CFG/$f")"; done > "$T/files.tsv"
jq -Rn '[inputs|split("\t")|{key:.[0],value:.[1]}]|from_entries' "$T/files.tsv" > "$T/files.json"

jq -n --arg version "$VERSION" --arg os "$(uname -s)" --arg arch "$(uname -m)" \
  --arg cfgdir "$([ -n "${CLAUDE_CONFIG_DIR:-}" ] && echo relocated || echo default)" \
  --slurpfile auth "$T/auth.json" --slurpfile settings "$T/settings.json" --slurpfile plugins "$T/plugins.json" \
  --slurpfile mp "$T/mp.json" --slurpfile gj "$T/gj.json" --slurpfile files "$T/files.json" --slurpfile tm "$T/timings.json" '
  {schema:1,
   cli:{version:(if $version=="" then null else $version end),install_method:$gj[0].global.install_method,
        auto_updates:$gj[0].global.auto_updates,os:$os,arch:$arch,config_dir:$cfgdir},
   sign_in:$auth[0],
   plugins:$plugins[0],
   marketplaces:$mp[0],
   mcp_servers:$gj[0].mcp,
   settings:$settings[0],
   files:$files[0],
   global_json:($gj[0].global|del(.install_method,.auto_updates)),
   timings:$tm[0]}'
