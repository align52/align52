# claude-drift.jq - compare two inventories made by claude-inventory.sh.
# usage: jq -n --slurpfile here here.json --slurpfile there there.json -f claude-drift.jq
def d($cat; $item; $kind; $h; $t; $text): {category:$cat, item:$item, kind:$kind, here:$h, there:$t, text:$text};
def bykey(f): map({key:f, value:.}) | from_entries;
def onoff: if . == true then "enabled" elif . == false then "disabled" else "unknown" end;
# generic three-way walk over two maps
def sets($a; $b): {gone: (($a|keys) - ($b|keys)), extra: (($b|keys) - ($a|keys)), both: (($a|keys) - (($a|keys) - ($b|keys)))};

$here[0] as $H | $there[0] as $T |
($H.plugins.installed | bykey(.id)) as $pa | ($T.plugins.installed | bykey(.id)) as $pb |
($H.marketplaces.list | bykey(.name)) as $ma | ($T.marketplaces.list | bykey(.name)) as $mb |
($H.mcp_servers | bykey(.name)) as $sa | ($T.mcp_servers | bykey(.name)) as $sb |
[
  (if $H.cli.version != $T.cli.version then
     d("cli";"version";"differs";$H.cli.version;$T.cli.version;"Claude Code \($H.cli.version // "not found") here, \($T.cli.version // "not found") there") else empty end),
  (if $H.cli.install_method != $T.cli.install_method then
     d("cli";"install_method";"differs";$H.cli.install_method;$T.cli.install_method;"installed by \($H.cli.install_method // "unknown") here, \($T.cli.install_method // "unknown") there") else empty end),
  (if ($H.sign_in.signed_in != $T.sign_in.signed_in) or ($H.sign_in.method != $T.sign_in.method) then
     d("sign_in";"state";"differs";$H.sign_in;$T.sign_in;
       "sign-in: \(if $H.sign_in.signed_in then "signed in (\($H.sign_in.method))" else "not signed in" end) here, \(if $T.sign_in.signed_in then "signed in (\($T.sign_in.method))" else "not signed in" end) there") else empty end),

  (sets($pa;$pb) as $s |
    ($s.gone[]  | d("plugin";.;"missing_there";$pa[.];null;"plugin \(.) missing there")),
    ($s.extra[] | d("plugin";.;"only_there";null;$pb[.];"plugin \(.) only there")),
    ($s.both[]  | . as $k | $pa[$k] as $a | $pb[$k] as $b |
      (if $a.version != $b.version then d("plugin";$k;"version";$a.version;$b.version;"plugin \($k) \($a.version) here, \($b.version) there") else empty end),
      (if $a.enabled != $b.enabled then d("plugin";$k;"enabled";$a.enabled;$b.enabled;"plugin \($k) \($a.enabled|onoff) here, \($b.enabled|onoff) there") else empty end),
      (if $a.scope != $b.scope then d("plugin";$k;"scope";$a.scope;$b.scope;"plugin \($k) scope \($a.scope) here, \($b.scope) there") else empty end),
      (if $b.files_present == false then d("plugin";$k;"files_missing_there";$a.files_present;false;"plugin \($k) is registered there but its files are not where the registry points") else empty end))),
  ($T.settings.enabledPlugins | to_entries[] | select(.value == true and ($pb[.key] == null)) |
     d("plugin";.key;"declared_not_installed_there";null;true;"plugin \(.key) is switched on in settings there but not installed")),

  (sets($ma;$mb) as $s |
    ($s.gone[]  | d("marketplace";.;"missing_there";$ma[.];null;"marketplace \(.) missing there")),
    ($s.extra[] | d("marketplace";.;"only_there";null;$mb[.];"marketplace \(.) only there")),
    ($s.both[]  | . as $k | if ($ma[$k]|del(.name)) != ($mb[$k]|del(.name)) then d("marketplace";$k;"source";$ma[$k];$mb[$k];"marketplace \($k) comes from a different source there") else empty end)),
  ($T.settings.extraKnownMarketplaces[] | select($mb[.] == null) |
     d("marketplace";.;"declared_not_added_there";null;true;"marketplace \(.) is named in settings there but not added")),

  (sets($sa;$sb) as $s |
    ($s.gone[]  | d("mcp";.;"missing_there";($sa[.]|{transport,command,url_host});null;"MCP server \(.) missing there")),
    ($s.extra[] | d("mcp";.;"only_there";null;($sb[.]|{transport,command,url_host});"MCP server \(.) only there")),
    ($s.both[]  | . as $k | $sa[$k] as $a | $sb[$k] as $b |
      (if ($a|{transport,command,command_hash,args_hash,url_host,url_hash}) != ($b|{transport,command,command_hash,args_hash,url_host,url_hash})
         then d("mcp";$k;"target";($a|{transport,command,url_host});($b|{transport,command,url_host});"MCP server \($k) points at a different command or address there") else empty end),
      (("headers","env") as $f |
        (if ($a[$f]|keys) != ($b[$f]|keys) then d("mcp";$k;"\($f)_names";($a[$f]|keys);($b[$f]|keys);"MCP server \($k): \($f) names differ (\($a[$f]|keys|join(",")) here, \($b[$f]|keys|join(",")) there)") else empty end),
        (($a[$f]|keys) - (($a[$f]|keys) - ($b[$f]|keys)) | .[] | . as $n |
          select($a[$f][$n] != $b[$f][$n] and $a[$f][$n] != "set" and $b[$f][$n] != "set") |
          d("mcp";$k;"\($f)_value";$n;$n;"MCP server \($k): the value of \($f) \($n) differs (value not shown)"))))),

  (sets($H.settings.key_hashes;$T.settings.key_hashes) as $s |
    ($s.gone[]  | d("settings";.;"missing_there";true;null;"settings key \(.) missing there")),
    ($s.extra[] | d("settings";.;"only_there";null;true;"settings key \(.) only there")),
    ($s.both[]  | select($H.settings.key_hashes[.] != $T.settings.key_hashes[.]) | d("settings";.;"differs";$H.settings.key_hashes[.];$T.settings.key_hashes[.];"settings key \(.) differs"))),

  (sets($H.files;$T.files) as $s |
    ($s.gone[]  | select(. != "settings.json") | d("file";.;"missing_there";$H.files[.];null;"\(.) missing there")),
    ($s.extra[] | select(. != "settings.json") | d("file";.;"only_there";null;$T.files[.];"\(.) only there")),
    ($s.both[]  | select(. != "settings.json") | select($H.files[.] != $T.files[.]) | d("file";.;"differs";$H.files[.];$T.files[.];"\(.) differs")))
] as $diffs |
{same: (($diffs|length) == 0), count: ($diffs|length), summary: [$diffs[].text], differences: [$diffs[]|del(.text)]}
