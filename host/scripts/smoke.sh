#!/bin/bash
# host/scripts/smoke.sh: builds Align52 with a core that has the fixture agent, runs it on a
# temporary data folder and drives it through its debug channel: a core ten seconds slow to start (the window shown
# before it is there, and a quit while it starts leaving nothing running), first-start welcome into the empty window,
# the project composer's agent control and Tab order (with no weights), ⌘N's New session menu (choosing a project and
# starting an agent whose terminal tab and sidebar row carry its mark from the start, waiting at Idle with "Waiting
# for a prompt" until its first prompt starts a turn), direct capture in a project, folder-trust and agent questions
# in a terminal's strip (with rule 5's global answer keys, affirm, speech into a reply field, and strip keys), the
# status menu and result pane, the workspace (shells, splits, Focus surface, dragging a tab, divider, Find, Copy/Paste,
# adopted agent sessions, sign-in terminal in Scratch, project task field growth and ⌘K destination list with Open a
# folder…, text size, close countdown, Move to sidebar and restore, Stop, terminal preferences), the sidebar's slide
# and scrolling without bars, Settings (what Return does, keyboard layout, the global session/answer/hold-to-talk
# recorders with their refusals, login and update rows, how long finished tasks are kept, terminal switches, text size,
# terminal scrollback pill), automatically kept work and Discard, Models and switching project by name, voice (a speech
# service allowed, a thought spoken, E to edit first, words spoken into a field, cancel and failure, with a tone made
# in the page in place of a microphone and a speech service of the check's own on this machine), picking an agent for
# one thought and refused agents, what the host opens and refuses to (with an opener of the check's own: nothing is
# opened on this Mac), links in a real terminal, a session's details sheet (⌘I), a terminal open in 8 places, previews
# beside a terminal (what a link opens, each kind, what a frame is held to by a page that tries everything it may not,
# align52 preview run as an agent runs it, staying current, a file that went away, a server that starts later, the
# keys, the ninth, a top-frame navigation, a restart), popping a workspace into its own window, speech on this Mac
# (Settings, download, helper, and real model language check when SPEECH_MODEL is set), quit and relaunch with the
# layout and previews restored and nothing rerun, closing and reopening a project, and typing in the restored terminal.
# Workspace steps use the passive app's standard input. On macOS 27 and newer the separate
# native writing-button check uses the desktop pointer and foreground window, including with
# --ci-native. Prints PASS or FAIL per promise; exits non-zero on any FAIL. SHOTS=<folder> also
# saves pictures of the app's own pages, taken by the app itself (`snapshot`), so no permission is involved.
set -u
host="$(cd "$(dirname "$0")/.." && pwd)"
root="$(cd "$host/.." && pwd)"
# --only <words>[,<words>…]: the build, the app's start and of the app's steps only the sections whose names hold one
# of these; the headless checks are left out. For a step that fails now and then, run in a loop: `--only Settings`.
only=""
ci_native=false
case "${1:-}" in
  --ci-native) ci_native=true ;;
  --only) only="${2:-}"; [ -n "$only" ] || { echo "--only takes words of a section's name, as the run prints it after ==" >&2; exit 2; } ;;
  "") ;;
  *) echo "usage: smoke.sh [--ci-native | --only <words of a section's name>[,<words of another's>]]" >&2; exit 2 ;;
esac
fails=0
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1${2:+: $2}"; fails=$((fails + 1)); }
# Each section says how long the one before it took, and the end lists them all, longest first: where a run's time
# goes, on a runner as at a desk.
section_name="" section_at=$SECONDS timings=""
section() {
  if [ -n "$section_name" ]; then
    echo "   ($((SECONDS - section_at)) s)"
    timings="$timings$((SECONDS - section_at)) s  $section_name"$'\n'
  fi
  section_name="$1" section_at=$SECONDS
  [ -z "$1" ] || echo "== $1"
}
# A section of the app's steps, which --only may leave out: `if part "…"; then … fi`.
part() {
  local word words
  if [ -n "$only" ]; then
    IFS=, read -ra words <<< "$only"
    for word in "${words[@]}"; do case "$1" in *"$word"*) section "$1"; return 0 ;; esac; done
    return 1
  fi
  section "$1"
}

section "Building the pages, the cores and the host"
(cd "$root/ui" && npm run --silent build >/dev/null) || { echo "FAIL  ui build"; exit 1; }
"$host/scripts/build-core.sh" >/dev/null && FIXTURES=1 "$host/scripts/build-core.sh" >/dev/null || { echo "FAIL  core build"; exit 1; }
"$host/scripts/build-speech.sh" >/dev/null 2>&1 || { echo "FAIL  speech helper build"; exit 1; }
cargo build --quiet --manifest-path "$host/Cargo.toml" || { echo "FAIL  host build"; exit 1; }

if part "Siri writing button in the native text fields"; then
  if [ "$(sw_vers -productVersion | cut -d. -f1)" -lt 27 ]; then
    echo "SKIP  The Siri writing button check needs macOS 27 or later."
  elif out="$(node "$root/scripts/native-orb-check.cjs" 2>&1)"; then
    pass "$(echo "$out" | tail -1 | sed 's/^PASS  //')"
  else
    fail "the native writing button check" "$out"
  fi
fi

# (The headless checks: none with --only.)
if [ -z "$only" ]; then
# CI runs these three independent suites in the required Mac page jobs.
if [ "$ci_native" = false ]; then
section "One type system (headless, every state of both pages)"
if out="$(node "$root/scripts/type-check.cjs" 2>&1)"; then pass "$(echo "$out" | tail -1 | sed 's/^PASS  //')"; else echo "$out" | grep '^FAIL' | sed 's/^FAIL  /  /'; fail "the type scale"; fi

section "Settings' words: a label that reads by itself and one sentence of help on every row, none of the words a person does not use (headless)"
if out="$(node "$root/scripts/words-check.cjs" 2>&1)"; then pass "$(echo "$out" | tail -1 | sed 's/^PASS  //')"; else echo "$out" | grep '^FAIL' | sed 's/^FAIL  /  /'; fail "Settings' words"; fi

section "The Composer's field is the person's while a thought is sent (headless, real keys, a core that answers late or refuses)"
if out="$(node "$root/scripts/composer-check.cjs" 2>&1)"; then pass "$(echo "$out" | tail -1 | sed 's/^PASS  //')"; else echo "$out" | grep '^FAIL' | sed 's/^FAIL  /  /'; fail "the Composer's field"; fi
fi

section "Links in terminals (headless, a real pointer and real keys, a host that keeps what it is asked to open)"
if out="$(node "$root/scripts/links-check.cjs" 2>&1)"; then pass "$(echo "$out" | tail -1 | sed 's/^PASS  //')"; else echo "$out" | grep '^FAIL' | sed 's/^FAIL  /  /'; fail "links in terminals"; fi

section "Voice, recorded by the page (headless, a microphone made in the page)"
if out="$(node "$root/scripts/voice-check.cjs" 2>&1)"; then pass "$(echo "$out" | tail -1 | sed 's/^PASS  //')"; else echo "$out" | grep '^FAIL' | sed 's/^FAIL  /  /'; fail "voice in the page"; fi

section "Speech on this Mac, in the page (headless, a microphone made in the page, a helper the check plays)"
if out="$(node "$root/scripts/speech-check.cjs" 2>&1)"; then pass "$(echo "$out" | tail -1 | sed 's/^PASS  //')"; else echo "$out" | grep '^FAIL' | sed 's/^FAIL  /  /'; fail "speech on this Mac in the page"; fi

section "Speech on this Mac, in the app (a short launch of its own; a tone and generated recordings, never the microphone)"
out="$(node "$root/scripts/speech-app-check.cjs" ${SPEECH_MODEL:+--model "$SPEECH_MODEL"} 2>&1)"
if [ $? = 0 ]; then echo "$out" | grep -E '^(PASS|NOTE)' | sed '$d'; pass "$(echo "$out" | tail -1 | sed 's/^PASS  //')"; else echo "$out" | grep -E '^(NOTE|FAIL)' | sed -E 's/^(NOTE|FAIL)  /  \1: /'; fail "speech on this Mac in the app" "$(echo "$out" | grep -q '^FAIL' || echo "$out" | grep -v '^ *at ' | tail -4 | tr '\n' '|' | cut -c1-400)"; fi

if [ -n "${SPEECH_MODEL:-}" ]; then
  section "Speech on this Mac is written in the language it is said in (the real helper and model; the Mac's voices in files)"
  if out="$(node "$root/scripts/speech-language-check.cjs" "$SPEECH_MODEL" 2>&1)"; then pass "$(echo "$out" | tail -1 | sed 's/^PASS  //')"; else echo "$out" | grep '^FAIL' | sed 's/^FAIL  /  /'; fail "the language of speech on this Mac"; fi
fi
fi

. "$host/../scripts/test-folder.sh"
fixture_folder ttup
tmp="$fixture_tmp"
export TMPDIR="$tmp"
app=
fixture_stop() {
  # Writing to the app's input once it has quit would end this script with SIGPIPE.
  trap '' PIPE
  [ -z "${app:-}" ] || { kill -0 "$app" 2>/dev/null && echo quit >&3 && sleep 1; }
  [ -z "${app:-}" ] || kill "$app" 2>/dev/null
  # The core idles out a minute after its last client; this one is ours, so it goes now.
  pkill -f "$tmp/" 2>/dev/null
  sleep 1
  pkill -9 -f "$tmp/" 2>/dev/null
}


log="$tmp/log"
mkdir -p "$tmp/agents" "$tmp/project" "$tmp/home"
# The shells the app starts, typed into here, are the person's shell in a home of the check's own (an empty
# configuration, which zsh would otherwise offer to write): none of them reads or writes the person's files.
: > "$tmp/home/.zshrc"
# A speech service of the check's own, on this machine: it answers a recording with the words in $tmp/says.
echo "nothing yet" > "$tmp/says"
python3 "$host/scripts/speech-fixture.py" "$tmp/says" "$tmp/speech.log" > "$tmp/port" &
for _ in $(seq 1 30); do [ -s "$tmp/port" ] && break; sleep 0.1; done
port="$(cat "$tmp/port")"
ln "$host/binaries/fixtures/align52" "$tmp/agents/fixture-agent"
# The fixture agent as a person types it into a shell, under its own name (the shim's).
ln "$host/binaries/fixtures/align52" "$tmp/agents/fixture"
# The project is a git repository with one commit, so a run can work in a copy of it (Keep and Discard).
printf '[user]\n\tname = Smoke\n\temail = smoke@example.com\n[init]\n\tdefaultBranch = main\n' > "$tmp/gitconfig"
export GIT_CONFIG_GLOBAL="$tmp/gitconfig" GIT_CONFIG_NOSYSTEM=1
git -C "$tmp/project" init -q && echo "smoke" > "$tmp/project/README" && echo "*.log" > "$tmp/project/.gitignore" && git -C "$tmp/project" add README .gitignore && git -C "$tmp/project" commit -qm "Start" \
  || { echo "FAIL  the project's repository"; exit 1; }
# What the host would have the system open goes to a file instead: nothing is opened on this Mac.
printf '#!/bin/sh\necho "$@" >> "%s"\n' "$tmp/opened" > "$tmp/opener" && chmod +x "$tmp/opener" && : > "$tmp/opened"
# A core slow to start, as a first start's can be (its new copy looked at by the system or a virus scanner, a slow
# disk): a stand-in that waits SMOKE_CORE_DELAY seconds (none unless a launch sets it) and then becomes the fixture
# core. The app copies it into its data folder and starts it from there, as it does the core it bundles. What it becomes
# is a copy, as the app's own core is: the fixture agent is the fixture core under another name, and the agents' shims,
# links to the core, pass over a file that is the core itself.
cp "$host/binaries/fixtures/align52" "$tmp/fixture-core"
printf '#!/usr/bin/perl\n# A core that starts late: it waits, then becomes the fixture core.\nsleep($ENV{SMOKE_CORE_DELAY} || 0);\nexec("%s", @ARGV) or die "$!";\n' \
  "$tmp/fixture-core" > "$tmp/slow-core" && chmod +x "$tmp/slow-core"

# Starts the app on the same data folder each time (or on $1, its core $2 seconds late, its lines in $3); its input is a
# new pipe on descriptor 3.
launch() {
  rm -f "$tmp/in"
  mkfifo "$tmp/in"
  env HOME="$tmp/home" PATH="$tmp/agents:$PATH" ALIGN52_DEBUG=1 ALIGN52_PASSIVE=1 ALIGN52_DATA="${1:-$tmp/data}" ALIGN52_PICK="$tmp/project" ALIGN52_OPEN="$tmp/opener" \
    CLAUDE_CONFIG_DIR="$tmp/no-history/claude" CODEX_HOME="$tmp/no-history/codex" SMOKE_CORE_DELAY="${2:-0}" \
    ALIGN52_CORE_EXE="$tmp/slow-core" ALIGN52_CORE_BUILD="$(cat "$host/binaries/fixtures/build.txt")" \
    "$host/target/debug/align52-app" < "$tmp/in" >> "${3:-$log}" 2>&1 &
  app=$!
  exec 3>"$tmp/in"
}
quit() {
  send quit
  for _ in $(seq 1 30); do kill -0 "$app" 2>/dev/null || return 0; sleep 0.1; done
  return 1
}

# (Its loop's variable is its own: a step's `line` kept the command last sent, and "the answered thought on its way"
# failed on that, in every run, with every read answered.)
send() { local line; for line in "$@"; do echo "$line" >&3; done; }
reports() { grep -c "\"event\":\"report\",\"label\":\"$1\"" "$log"; }
# The data of the next report from page $1 after sending it $2: `ask workspace "text .sheet"`.
ask() {
  local before; before=$(reports "$1")
  send "${2%% *} $1 ${2#* }"
  for _ in $(seq 1 50); do
    [ "$(reports "$1")" -gt "$before" ] && {
      grep "\"event\":\"report\",\"label\":\"$1\"" "$log" | tail -1 | python3 -c 'import json,sys; print(json.load(sys.stdin)["data"])'
      return
    }
    sleep 0.1
  done
}
# Waits up to $3 seconds until what `ask $1 $2` returns contains $4.
until_has() {
  local deadline=$((SECONDS + $3)) got=""
  while [ $SECONDS -le $deadline ]; do
    got="$(ask "$1" "$2")"
    case "$got" in *"$4"*) return 0 ;; esac
    sleep 0.3
  done
  echo "      last: $(echo "$got" | tr '\n' '|' | cut -c1-200)"
  return 1
}
# A page expression, for the workspace's debug handle `__ws`: `js workspace "__ws.ui.view"`.
js() { ask "$1" "eval $2"; }
# In the full run Send to project opens the fixture folder. A section run on its own needs the same folder.
fixture_project() {
  [ -z "${project:-}" ] || [ "$project" = None ] || return 0
  js workspace "(__ws.command('open-workspace'), 1)" >/dev/null
  until_has workspace "eval String([...__ws.records.projects.values()].some(p=>p.kind==='folder'))" 10 "true" || return 1
  project=$(js workspace "[...__ws.records.projects.values()].find(p=>p.kind==='folder').id")
}

shot() {
  [ -n "${SHOTS:-}" ] || return 0
  mkdir -p "$SHOTS"; send "snapshot ${2:-workspace} $SHOTS/$1.png"; sleep 0.5
}
# A line typed into the workspace's shown terminal.
hstate() { send state; sleep 0.5; grep '"event":"state"' "$log" | tail -1 | python3 -c "import json,sys; d=json.load(sys.stdin); print($1)"; }
term_line() { js workspace "__ws.type('$1')" >/dev/null; sleep 0.4; }
screen() { echo "eval __ws.text()"; }
# A key pressed on the element `$2` of page $1 (the strip's or a sheet's keys act on what has the keyboard).
press() { js "$1" "(()=>{const t=document.querySelector('$2');t?.focus();t?.dispatchEvent(new KeyboardEvent('keydown',{key:'$3',bubbles:true,cancelable:true,metaKey:${4:-false}}));return !!t})()"; }
thought() { echo "eval [...__ws.records.thoughts.values()].find(t=>t.text==='$1')?.$2"; }
# The Settings row named $1, as the sheet shows it.
# Settings measures the available width. Drive the choice in the form the person sees.
choose_in() {
  js workspace "(async r => { const side = [...r.querySelectorAll('[role=radio]:enabled')].find(b => b.textContent === '$2'); if (side) side.click(); else { r.querySelector('.surface-chip').click(); await new Promise(queueMicrotask); [...r.querySelectorAll('[role=menuitemradio]')].find(b => b.title === '$2').click(); } return 1; })($(setting "$1"))" >/dev/null;
}
setting() { echo "[...document.querySelectorAll('.set-pane .set')].find((r) => r.querySelector('.t')?.textContent === '$1')"; }
# What the foot of Settings says of the row named $1, as it does while the row has the keyboard (the page is told as focus tells it:
# a passive window is not given the keyboard by the system).
foot_of() { js workspace "(r => (r.dispatchEvent(new FocusEvent('focusin', { bubbles: true })), 1))($(setting "$1"))" >/dev/null; sleep 0.3; ask workspace "text .sheet .sh-hint"; }

if part "Quit while the core starts (a short launch of its own, its core ten seconds slow)"; then
# Quit two seconds in, the core still starting: the app ends, the core is ended with it, and none starts after it has
# gone (by then the stand-in would have become the core). A folder of its own, so that a core is started, not found.
early="$tmp/quit-early"
launch "$early" 10 "$tmp/quit-early.log"
sleep 2
quit && ended=at-once || ended="not within 3 s"
sleep 9
left="$(pgrep -fl "$early" | cut -c1-120 | tr '\n' ';')"
[ "$ended" = at-once ] && [ -z "$left" ] \
  && pass "quit two seconds into a core's ten-second start: the app ends at once, and no core is left behind or starts after it" \
  || fail "quit while the core starts" "the app ended $ended; running from its folder 12 s after launch: ${left:-nothing}"
kill "$app" 2>/dev/null; pkill -f "$early" 2>/dev/null
fi

if part "A core that cannot start (a short launch of its own)"; then
# A core that ends before it listens: the app says why on its standard error and ends with 101 through its own exit,
# as a quit does (it says "quitting" and "quit"; the window's frame is kept, on Windows the icon taken away), not from
# the thread that waited for the core.
printf '#!/bin/sh\nexit 3\n' > "$tmp/no-core" && chmod +x "$tmp/no-core"
env HOME="$tmp/home" ALIGN52_DEBUG=1 ALIGN52_PASSIVE=1 ALIGN52_DATA="$tmp/no-core-data" CLAUDE_CONFIG_DIR="$tmp/no-history/claude" CODEX_HOME="$tmp/no-history/codex" \
  ALIGN52_CORE_EXE="$tmp/no-core" ALIGN52_CORE_BUILD="$(cat "$host/binaries/fixtures/build.txt")" \
  "$host/target/debug/align52-app" < /dev/null > "$tmp/no-core.log" 2> "$tmp/no-core.err" &
failing=$!
for _ in $(seq 1 100); do kill -0 "$failing" 2>/dev/null || break; sleep 0.1; done
if kill -0 "$failing" 2>/dev/null; then kill "$failing"; code="still running after 10 s"; else wait "$failing"; code=$?; fi
said="$(grep -c 'Align52 failed to start: the core ended before it listened' "$tmp/no-core.err") $(grep -c '"event":"quitting"' "$tmp/no-core.log") $(grep -c '"event":"quit"}' "$tmp/no-core.log")"
[ "$code" = 101 ] && [ "$said" = "1 1 1" ] \
  && pass "a core that cannot start: the app says why and ends with 101 through its own exit, as a quit does" \
  || fail "a core that cannot start" "exit $code; why, quitting, quit said: $said; $(cat "$tmp/no-core.err"); $(grep -v '"event":"report"' "$tmp/no-core.log" | tail -3 | tr '\n' '|' | cut -c1-300)"
fi

section "Driving the app on $tmp/data"
# Its first start's core is slow too: ten seconds pass before it listens. Neither the window nor the page's word that
# it has drawn waits for it (host.ready goes out before the core's welcome). Judged by cause, not by the clock, which
# runs slower on some Macs than on others: the window is shown before the core is there, by the page's word or by the
# host's fallback 3 s after the window is made (on a slow Mac the page itself takes longer than that), and the page's
# word reaches the host before the core is there. 5 s is only a net for the window. The page has the core once it is
# there, for all that follows.
launch "$tmp/data" 10
# Until the window and the page's word are both said, or the core is there.
for _ in $(seq 1 120); do
  if grep -q '"event":"ready"' "$log" || { grep -q '"event":"window"' "$log" && grep -q '"event":"page-ready"' "$log"; }; then break; fi
  sleep 0.1
done
shot core-starting workspace
# Where each was said first in the app's lines; one said before the core is before its line, or the core not yet there.
at() { grep -n "\"event\":\"$1\"" "$log" | head -1 | cut -d: -f1; }
core_at="$(at ready)"
first() { [ -n "$1" ] && { [ -z "$core_at" ] || [ "$1" -lt "$core_at" ]; }; }
window="$(grep -m1 '"event":"window"' "$log")"
shown="$(echo "$window" | grep -o '"ms":[0-9]*' | grep -o '[0-9]*$')"
by="$(echo "$window" | grep -o '"by":"[a-z]*"' | cut -d'"' -f4)"
said="$(grep -m1 '"event":"page-ready"' "$log" | grep -o '"ms":[0-9]*' | grep -o '[0-9]*$')"
first "$(at window)" && window_first=yes || window_first=no
first "$(at page-ready)" && page_first=yes || page_first=no
window_said="not shown"; [ -n "$shown" ] && window_said="shown by the $by at $shown ms"
page_said="never"; [ -n "$said" ] && page_said="at $said ms"
[ "$window_first" = yes ] && [ "$page_first" = yes ] && [ "${shown:-99999}" -le 5000 ] \
  && pass "with a core ten seconds slow to start, the window is shown before it is there ($shown ms after the launch, by the $by), and the page said it had drawn before it too ($said ms)" \
  || fail "the window does not wait for the core" "the window: $window_said, before the core: $window_first; the page said it had drawn: $page_said, before the core: $page_first"
for _ in $(seq 1 200); do grep -q '"event":"ready"' "$log" && break; sleep 0.1; done
# FRONT=1: the app's window in front of the other apps' for the run (the keyboard stays where it is), so that what a
# covered window would not draw is checked too.
[ -n "${FRONT:-}" ] && send front
grep -q '"event":"ready"' "$log" && pass "the app starts and reaches its own core" || { fail "the app starts" "$(tail -3 "$log")"; exit 1; }
# The host shows the window a moment after the first picture with the records is laid out: its line is waited for. On this
# first start (an empty data folder, no agent's history) the first picture is the welcome, before the empty window.
until_has workspace "eval __ws.ui.view + ' ' + !!document.querySelector('.welcome .wc')" 10 "empty true" \
  && for _ in $(seq 1 100); do grep -q '"event":"window"' "$log" && break; sleep 0.1; done && grep -q '"event":"window"' "$log" \
  && pass "the workspace window opens at launch, on the welcome, once its page has drawn" || fail "the workspace window opens"
# A core built with its fixtures lists its agents when asked, as a normal one does at start, and runs their commands then.
send 'call put {"c":"prefs","id":"agent","patch":"fixture"}' 'call agents.detect {}'
# Every agent on this Mac answers in its own time, and one asks its servers first: what follows waits for them all,
# since their rows redraw the pages, which is no rest.
for _ in $(seq 1 100); do grep -q '"name":"agents.detect"' "$log" && break; sleep 0.1; done
# A context menu is the system's: the check never lets one open on the screen, and runs its items itself.
js workspace "(__ws.menu.dry = true)" >/dev/null
sleep 1
shot collapsed-idle
shot home workspace
# First start (ui/src/workspace/welcome.tsx): with no agent's history to offer (the app is given empty folders for Claude
# Code's and Codex's, so this is the same on every machine), the welcome comes by itself before the empty window, one step in
# view: opening a project, choosing agents and setting up voice. Each can be skipped; after
# the last the empty window shows with one folder key.
welcome="document.querySelector('.welcome .wc')"
stepnow="eval (w => w ? w.querySelector('.wc-m').getAttribute('aria-label') + '|' + w.querySelector('h1').childNodes[0].textContent : 'none')($welcome)"
until_has workspace "eval (w => w ? w.querySelector('.wc-m').getAttribute('aria-label') + ' ' + /^Open a project/.test(w.querySelector('h1').textContent) + ' ' + !document.querySelector('.home:not(.row)') + ' ' + String(__ws.ui.sheet) + ' ' + __ws.records.prefs.get('setup_hidden')?.value : 'none')($welcome)" 10 "Step 1 of 3 true true null false" \
  && pass "with no agent's history, the first start shows the welcome by itself before the empty window: its first step, the projects, no sheet over it, and that the first start was seen is written down" || fail "the first start's welcome" "$(ask workspace "$stepnow")"
walked=yes
for want in "Step 2 of 3|Your agents" "Step 3 of 3|Talk instead of typing"; do
  js workspace "(document.querySelector('.welcome .wc-skip').click(), 1)" >/dev/null
  until_has workspace "$stepnow" 5 "$want" || { walked="it did not reach: $want"; break; }
done
[ "$walked" = yes ] && js workspace "(document.querySelector('.welcome .wc-skip').click(), 1)" >/dev/null \
  && until_has workspace "text .empty-window" 5 "Open a folder…" \
  && [ "$(js workspace "document.querySelectorAll('.empty-window button').length")" = 1 ] \
  && pass "the welcome finishes in the empty window with one folder key" || fail "empty window" "$walked"
# A Mac may ask for reduced motion (Accessibility, Reduce motion; GitHub's Mac runners have it on): then the light is
# held still at every level and the sidebar does not slide, as the person asked, and the steps hold the app to that.
reduced="$(js workspace "String(matchMedia('(prefers-reduced-motion: reduce)').matches)")"
[ "$reduced" = true ] && echo "NOTE  this Mac asks for reduced motion: the light and the sidebar are held to staying still"
usual="$([ "$reduced" = true ] && echo still || echo full)"
# “Frames”. The sidebar keeps project facts in the space where the decorative shapes stood.
[ "$(js workspace "document.querySelectorAll('.side .spark,.side .glyph').length")" = 0 ] \
  && pass "the sidebar has no decorative shapes" || fail "sidebar decoration"
# The Settings sheet's microphone trial needs a secure page that offers getUserMedia; nothing here asks for it.
[ "$(js workspace "String(isSecureContext && typeof navigator.mediaDevices?.getUserMedia === 'function')")" = true ] \
  && pass "the workspace page may ask for the microphone (secure, with getUserMedia)" || fail "the workspace page offers getUserMedia"

new_task() {
  fixture_project || return 1
  js workspace "(() => { if (__ws.ui.sheet) __ws.dismiss(); __ws.show('$project'); __ws.open({kind:'capture',session:''}); return true; })()" >/dev/null
  until_has workspace "eval String(!!document.querySelector('#capture-input')?.offsetWidth)" 5 true &&
    js workspace "(document.querySelector('#capture-input').focus(), true)" >/dev/null
}
# Who runs a thought is one control in the Composer's foot: the mark and name of the agent that runs it and a chevron,
# which opens a list in the chip's style; no row of rings, no weight key, no system menu (NOTES §13).
new_task
agentc="document.querySelector('.sheet .cap-agent')"
until_has workspace "eval String($agentc?.dataset.agent === 'fixture' && !!$agentc.querySelector('.amark') && $agentc.title === 'Agent for the next task: Fixture agent' && $agentc.getAttribute('aria-label') === 'Choose agent, Fixture agent' && !document.querySelector('.hx .list, .rail .off, .home .rings, .sheet .cap-row select, .sheet .cap-weight'))" 5 "true" \
  && pass "who runs a thought is one control: the agent's mark and name with a chevron, named in its tooltip and for VoiceOver; no row of rings, no weight control, no names in the rail" || fail "the agent control" "$(js workspace "$agentc?.outerHTML.slice(0, 200)")"
js workspace "($agentc.click(), 1)" >/dev/null
until_has workspace "eval String(!!document.querySelector('.sheet .agent-list:popover-open'))" 3 "true" || fail "the agent control opens its list"
other="$(js workspace "document.querySelector('.sheet .agent-list [role=option][data-agent^=fixture-]:not([data-s=off])')?.dataset.agent ?? ''")"
if [ -n "$other" ]; then
  js workspace "(document.querySelector('.sheet .agent-list [data-agent=$other]').click(), 1)" >/dev/null
  until_has workspace "eval $agentc.dataset.agent" 3 "$other" \
    && [ "$(js workspace "__ws.records.prefs.get('agent').value + ' ' + __speech.cap.agent")" = "fixture $other" ] \
    && pass "the control's list picks another agent for the thought being written; the default, the core's preference, stays as it was" || fail "picking an agent from the list"
  # The list comes in the page's next frame: the row is clicked once it is there.
  js workspace "($agentc.click(), 1)" >/dev/null
  until_has workspace "eval String(!!document.querySelector('.sheet .agent-list [data-agent=fixture]'))" 3 "true" \
    && js workspace "(document.querySelector('.sheet .agent-list [data-agent=fixture]').click(), 1)" >/dev/null
  until_has workspace "eval $agentc?.dataset.agent + ' ' + __speech.cap.agent" 3 "fixture undefined" || fail "the usual agent is chosen again"
else
  js workspace "(document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), 1)" >/dev/null
fi

# The task sheet keeps Talk available with a draft. Start follows it once enabled.
tab_from_agent() {
  local steps=$1 order="" i
  js workspace "($agentc.focus(), 1)" >/dev/null
  for ((i=0; i<steps; i++)); do
    send "tabkey workspace"
    sleep 0.4
    order="$order $(js workspace "(a => a.id || a.getAttribute('aria-label') || a.querySelector('.capture-action')?.textContent || a.tagName)(document.activeElement)")"
  done
  echo "$order"
}
order_empty=$(tab_from_agent 2)
js workspace "(document.querySelector('.sheet #capture-input').focus(), document.execCommand('insertText', false, 'Tab through the foot'), 1)" >/dev/null
order_text=$(tab_from_agent 3)
[ "$order_empty|$order_text" = " capture-input Talk| capture-input Talk Start" ] && pass "Tab from the agent reaches the field, Talk and, with a draft, Start" || fail "Tab through the Composer's foot" "$order_empty | $order_text"
js workspace "(document.querySelector('.sheet #capture-input').focus(), document.execCommand('selectAll'), document.execCommand('delete'), 1)" >/dev/null

js workspace "(__ws.dismiss(),1)" >/dev/null

if part "New session menu, agent mark, waiting session and first prompt"; then
fixture_project || { fail "the fixture folder opens"; exit 1; }
until_has workspace "text #sidebar" 10 "project" && pass "choosing a folder opens it as a workspace" || fail "the folder opens"
js workspace "(window.smokePriorTerminals = new Set(__ws.records.terminals.keys()), __ws.command('new-task'), 1)" >/dev/null
until_has workspace "eval String(!!document.activeElement?.closest('#session-menu:popover-open') && !document.querySelector('.sheet'))" 5 "true" \
  && until_has workspace "text #session-menu" 5 "Fixture agent" \
  && pass "⌘N opens the New session menu above the workspace with its project and installed agents" || fail "New session menu opens" "$(ask workspace "text #session-menu")"
shot new-session-menu workspace
ask workspace "click #session-menu .session-project" >/dev/null
until_has workspace "eval document.querySelector('#session-menu')?.getAttribute('aria-label') + ' ' + (document.querySelector('#session-menu button[value=\"$project\"]')?.textContent ?? '')" 5 "Choose project project" \
  && ask workspace "click #session-menu button[value=\"$project\"]" >/dev/null \
  && until_has workspace "eval document.querySelector('#session-menu')?.getAttribute('aria-label') + ' ' + !!document.querySelector('#session-menu button[value=fixture]')" 5 "New session true" \
  && ask workspace "click #session-menu button[value=fixture]" >/dev/null \
  && pass "choosing a project in New session starts the chosen agent in a terminal there" || fail "New session project choice" "$(ask workspace "text #session-menu")"
until_has workspace "eval String(!!__ws.current()?.id && !smokePriorTerminals.has(__ws.current().id) && __ws.records.terminals.get(__ws.current().id)?.agent === 'fixture')" 10 "true" \
  || fail "New session opens a terminal for the agent"
ns=$(js workspace "__ws.current().id")
until_has workspace "eval String(!!document.querySelector('.tab[data-id=\"$ns\"] .st.of svg.amark') && !!document.querySelector('.row.s[data-id=\"$ns\"] .st.of svg.amark'))" 5 "true" \
  && pass "the session's terminal tab and sidebar row carry the agent's mark from the start" || fail "agent mark on tab and sidebar"
until_has workspace "eval (s => s ? s.adopted + ' ' + s.state + ' ' + s.turn : 'none')([...__ws.records.sessions.values()].find(s => s.terminal_id === '$ns'))" 10 "true idle 0" \
  && until_has workspace "eval String(!document.querySelector('.tab[data-id=\"$ns\"] svg.amark[data-working]') && !document.querySelector('.row.s[data-id=\"$ns\"] svg.amark[data-working]') && document.querySelector('.row.s[data-id=\"$ns\"]')?.innerText.includes('Waiting for a prompt'))" 5 "true" \
  && [ "$(hstate 'd["status"]["description"]')" = Align52 ] \
  && pass "a session started without a task leaves Starting for Idle, says Waiting for a prompt with a still mark and leaves the status icon at rest" || fail "waiting session" "$(js workspace "(s => JSON.stringify(s))([...__ws.records.sessions.values()].find(s => s.terminal_id === '$ns'))")"
shot waiting-session workspace
until_has workspace "$(screen)" 10 "fixture-agent" || fail "the waiting session's fixture agent starts"
term_line "First prompt"
until_has workspace "eval (s => s ? s.state + ' ' + s.turn + ' ' + (__ws.records.thoughts.get(s.thought_id ?? '')?.text ?? '') : 'none')([...__ws.records.sessions.values()].find(s => s.terminal_id === '$ns'))" 10 "working 1 First prompt" \
  && until_has workspace "eval document.querySelector('.tab[data-id=\"$ns\"] .lbl')?.textContent" 5 "First prompt" \
  && pass "the first prompt typed into a waiting session creates its first thought and starts a turn" || fail "first prompt starts a turn" "$(ask workspace "$(screen)" | tail -3 | tr '\n' '|')"
term_line "event:turn_finished:Ready from terminal."
until_has workspace "eval [...__ws.records.results.values()].some(r => r.summary === 'Ready from terminal.')" 10 "True" || fail "the waiting session's first turn finishes"
js workspace "(__ws.call('terminal.stop', { id: '$ns' }), 1)" >/dev/null
until_has workspace "eval __ws.records.terminals.get('$ns')?.state" 8 "exited" && js workspace "(__ws.focusSession('$ns'), __ws.command('close-tab'), 1)" >/dev/null
fi

if part "Capture in a project"; then
fixture_project || { fail "the fixture folder opens"; exit 1; }
new_task
js workspace "(__speech.cap.dest = undefined, __motion.redraw(), true)" >/dev/null
until_has workspace "eval String(!!document.querySelector('.sheet #capture-input') && !document.querySelector('.sheet #dest-chip'))" 5 true || fail "the Composer omits its current project"
until_has workspace "eval String(document.activeElement === document.querySelector('.sheet #capture-input'))" 5 "true" || fail "the project Composer takes the keyboard"
ask workspace "type Hello from the smoke" >/dev/null
ask workspace "key Enter" >/dev/null
until_has workspace "$(thought 'Hello from the smoke' phase)" 8 "working" \
  && [ "$(js workspace "String([...__ws.records.thoughts.values()].find(t=>t.text==='Hello from the smoke')?.hold_until == null)")" = true ] \
  && [ "$(hstate 'd["status"]["description"]')" = Align52 ] \
  && pass "a typed project task starts working without a hold and leaves the status icon at rest" || fail "direct capture"
fi

if part "The run, its questions and its result"; then
js workspace "(__ws.focusSession([...__ws.records.thoughts.values()].find(t=>t.text==='Hello from the smoke').session_id),1)" >/dev/null
until_has workspace "$(screen)" 10 "fixture-agent" || fail "the agent's terminal opens"
term_line "print:Do you trust the files in this folder?"
until_has workspace "eval [...__ws.records.questions.values()].some(q=>q.state==='open')" 10 True || fail "a prompt is open"
terminal=$(hstate 'd["status"]["prompts"][0]["terminal"]')
send "menu tray-terminal-$terminal"
shot trust workspace
until_has workspace "text .strip" 5 "asks in its terminal" \
  && pass "the trust prompt shows in its pane's strip, which sends the keyboard to the terminal" || fail "the trust prompt shows in its pane"
# The answer keys always do something (plan, "Where Align52 shows itself", rule 5): on a question only its terminal
# answers, ⌃⌥Y, ⌃⌥N and ⌃⌥J each bring the window forward at that terminal, and none asks the core to answer it.
inputs=$(grep -c '"event":"input"' "$log")
moved=0
for k in y n j; do
  js workspace "(__ws.show('statistics'), 1)" >/dev/null
  until_has workspace "eval __ws.ui.view" 3 "statistics" >/dev/null && send "hotkey $k" && until_has workspace "eval __ws.ui.view" 5 "$project" >/dev/null && moved=$((moved + 1))
done
[ "$moved" = 3 ] && [ "$(grep -c '"event":"input"' "$log")" = "$inputs" ] && [ "$(grep -c '"event":"key","goes":"Question(' "$log")" -ge 3 ] \
  && pass "rule 5: on a question only its terminal answers, ⌃⌥Y, ⌃⌥N and ⌃⌥J each bring the window to that terminal, and none answers for the person" \
  || fail "the answer keys on a terminal question" "$moved of 3"
term_line "event:ready"
until_has workspace "eval String(![...__ws.records.questions.values()].some(q => q.state==='open' && q.reply_via==='terminal'))" 5 "true" || fail "the answered trust prompt clears"
term_line "event:turn_started"
term_line "ask:Deploy to staging?"
until_has workspace "eval [...__ws.records.questions.values()].some(q=>q.state==='open')" 10 True || fail "a prompt is open"
terminal=$(hstate 'd["status"]["prompts"][0]["terminal"]')
send "menu tray-terminal-$terminal"
shot answer workspace
until_has workspace "text .strip" 5 "Deploy to staging?" && ask workspace "text .strip" | grep -q "Yes" \
  && pass "the same question shows in its pane's strip with the same answers" || fail "the question shows in its pane"
until_has workspace "eval String(!!document.querySelector('.side [aria-label=\"A terminal waits\"]'))" 5 true && pass "the project marks its waiting terminal" || fail "waiting terminal sign"
shot pane-question workspace
send affirm
until_has workspace "$(screen)" 10 "answer:yes" && pass "affirm, as its global shortcut sends it, answers the agent" \
  || fail "affirm answers the question"
term_line "ask:Ship it too?"
until_has workspace "text .strip" 10 "Ship it too?" || fail "a second question shows in the pane"
# Speech into the question's reply: the words arrive in the field, and nothing is sent before Return. The voice is a
# tone made in the page, so no microphone is opened; the service is the check's own.
send "call put {\"c\":\"prefs\",\"id\":\"speech_by\",\"patch\":{\"server\":\"http://127.0.0.1:$port\",\"model\":\"fixture-speech\"}}"
echo "yes, and tag the release" > "$tmp/says"
reply="document.querySelector('.strip .reply input')"
until_has workspace "eval String(!!__ws.records.prefs.get('speech_by')?.value)" 3 "true" \
  && js workspace "(__speech.talk.source = 'tone', $reply.focus(), $reply.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', altKey: true, bubbles: true, cancelable: true })), 1)" >/dev/null
until_has workspace "eval document.querySelector('.strip .reply')?.dataset.hears + ' ' + !!document.querySelector('.strip .reply .lvl')" 5 "true true" \
  && pass "⌥Space held in a question's reply field records for that field: its wave shows in the field's own row" || fail "the reply field listens"
sleep 1
js workspace "(document.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', key: ' ', bubbles: true })), 1)" >/dev/null
until_has workspace "eval $reply.value + ' ' + __speech.live() + ' ' + __ws.records.dictations.size" 10 "yes, and tag the release false 0" \
  && [ "$(js workspace "String(!!document.querySelector('.strip [data-question]'))")" = true ] && [ "$(ask workspace "$(screen)" | grep -c 'answer:')" = 1 ] \
  && pass "what was said arrives in the reply field as words; the question is still open and nothing was sent to the agent; no microphone and no row is left" || fail "speech into a reply field" "$(js workspace "$reply.value + ' ' + JSON.stringify(__speech.talk)")"
js workspace "($reply.value = '', 1)" >/dev/null
send 'call delete {"c":"prefs","id":"speech_by"}'
press workspace ".strip [data-question]" 1 >/dev/null
# (An earlier answer already printed one "answer:yes", so the first wait is met before this key's own is there: the count
# is waited for, not read once.)
yes_count() { ask workspace "$(screen)" | grep -c 'answer:yes'; }
for _ in $(seq 1 30); do [ "$(yes_count)" = 2 ] && break; sleep 0.3; done
[ "$(yes_count)" = 2 ] \
  && pass "the strip's key 1, pressed while it has the keyboard, answers the agent" || fail "the strip's keys answer"
fi

if part "The status menu and the workspace"; then
send "where behind"
term_line "ask:Rule one?"
until_has workspace "eval [...__ws.records.questions.values()].some(q=>q.state==='open' && q.prompt==='Rule one?')" 10 True || fail "a fixture terminal waits"
[ "$(hstate 'd["status"]["description"]')" = "Align52 — a terminal waits" ] || fail "waiting terminal status"
terminal=$(hstate 'd["status"]["prompts"][0]["terminal"]')
send "menu tray-terminal-$terminal"
until_has workspace "eval __ws.current()?.id" 5 "$terminal" || fail "status menu selects the waiting terminal"
send "hotkey y"
until_has workspace "$(screen)" 10 "answer:yes" || fail "answer from another app"
term_line "event:turn_finished:All green."
until_has workspace "eval [...__ws.records.results.values()].some(r=>r.summary==='All green.')" 10 True || fail "the result reaches the window"
[ "$(hstate 'd["status"]["description"]')" = Align52 ] || fail "a result leaves the icon at rest"
send "where system"
js workspace "(__ws.open({kind:'review',thought:[...__ws.records.results.values()].find(r=>r.summary==='All green.').thought_id,report:true}),1)" >/dev/null
until_has workspace "text .result-pane" 5 "All green." || fail "the result opens in the workspace"
shot result workspace
fi

if part "The workspace"; then
js workspace "(window.smokePriorTerminals = new Set(__ws.engines.keys()), __ws.command('new-terminal'), 1)" >/dev/null
until_has workspace "eval String(!!__ws.current()?.id && !smokePriorTerminals.has(__ws.current().id) && !!__ws.engines.get(__ws.current().id)?.attached)" 10 "true" || fail "the new shell attaches to the selected tab"
shell=$(js workspace "__ws.current().id")
until_has workspace "eval __ws.text('$shell')" 10 "project" || fail "a new terminal shows its shell"
js workspace "(__ws.engines.get('$shell').term.input('echo smoke-\$((6*7))\\r',true),1)" >/dev/null
until_has workspace "eval __ws.text('$shell')" 10 "smoke-42" && pass "a new terminal runs a shell that is typed into and answers" || fail "type and read a shell"
js workspace "(__ws.command('split-right'), 1)" >/dev/null
sleep 1
js workspace "(__ws.command('split-down'), 1)" >/dev/null
until_has workspace "eval JSON.stringify(__ws.layout('$project').tree).match(/\"axis\"/g)?.length" 5 "2" \
  && [ "$(ask workspace "eval document.querySelectorAll('.pane:not([hidden])').length")" = 3 ] \
  && pass "split right then split down nest two splits, each with a fresh terminal" || fail "nested splits"
[ "$(js workspace "String(document.querySelectorAll('.pane.focus').length === 1 && !document.querySelector('.deck-pane-tools, .pane-tools, .toolbar'))")" = true ] \
  && pass "one pane has the keyboard, and no pane carries a toolbar" || fail "the panes' chrome"
shot splits workspace
sleep 1
until_has workspace "eval String([...__ws.engines].every(([id,e])=>!e.element.isConnected||e.element.hidden||(__ws.records.terminals.get(id).cols===e.term.cols&&__ws.records.terminals.get(id).rows===e.term.rows)))" 5 "true" \
  && pass "each shown terminal's size is its process's, after the splits resized it" || fail "terminal sizes follow the panes"
js workspace "(__ws.command('focus'), 1)" >/dev/null
until_has workspace "eval String(document.querySelectorAll('.pane:not([hidden])').length)" 3 "1" \
  && js workspace "(__ws.command('focus'), 1)" >/dev/null \
  && until_has workspace "eval String(document.querySelectorAll('.pane:not([hidden])').length)" 3 "3" \
  && pass "Focus surface shows the selected pane alone, and again all of them" || fail "focus surface"
# Drag the agent's tab onto the bottom edge of the last pane.
js workspace "(()=>{const tab=document.querySelector('.tab:not([data-id=project])');const panes=document.querySelectorAll('.pane');const r=panes[panes.length-1].getBoundingClientRect();const t=tab.getBoundingClientRect();const ev=(k,x,y)=>tab.dispatchEvent(new PointerEvent(k,{bubbles:true,pointerId:7,isPrimary:true,button:0,clientX:x,clientY:y}));ev('pointerdown',t.x+10,t.y+10);ev('pointermove',t.x+30,t.y+30);ev('pointermove',r.x+r.width/2,r.bottom-8);ev('pointerup',r.x+r.width/2,r.bottom-8);return 1})()" >/dev/null
until_has workspace "eval JSON.stringify(__ws.layout('$project').tree).match(/\"axis\"/g)?.length" 5 "3" \
  && pass "dragging a tab to a pane's edge moves it into a new pane there" || fail "drag a tab"
divider=".divider"
ask workspace "eval (document.querySelector('$divider').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true})),1)" >/dev/null
r1=$(ask workspace "eval document.querySelector('$divider').getAttribute('aria-valuenow')")
ask workspace "eval (document.querySelector('$divider').dispatchEvent(new MouseEvent('dblclick',{bubbles:true})),1)" >/dev/null
r2=$(ask workspace "eval document.querySelector('$divider').getAttribute('aria-valuenow')")
[ "$r1" = 52 ] && [ "$r2" = 50 ] && pass "a divider resizes and a double-click balances it" || fail "divider" "$r1 then $r2"
shot moved workspace
js workspace "(__ws.focusSession('$shell'), 1)" >/dev/null
js workspace "(__ws.command('find'), 1)" >/dev/null
until_has workspace "eval String(document.activeElement?.id === 'find-text' && !!document.querySelector('.pane.focus .terminal-find'))" 3 true && pass "Find opens in the active terminal" || fail "Find opens"
for query in smoke-42 no-such-text-here; do
  js workspace "((f) => (f.value='$query',f.dispatchEvent(new Event('input',{bubbles:true})),1))(document.querySelector('#find-text'))" >/dev/null
  if [ "$query" = smoke-42 ]; then until_has workspace "text .terminal-find [role=status]" 3 "of" || fail "a scrollback match"; fi
done
until_has workspace "text .terminal-find [role=status]" 3 "No matches" && pass "Find reports a missing match" || fail "Find"
press workspace "#find-text" Escape >/dev/null
until_has workspace "eval String(!document.querySelector('.terminal-find') && !!document.activeElement.closest('.xterm'))" 3 true && pass "Escape returns the keyboard to the terminal" || fail "Find dismissal"
# Copy and Paste go through a pasteboard of the check's own: the person's clipboard is never touched.
selected=$(js workspace "(t => { t.selectAll(); const text=t.getSelection(); __ws.command('copy'); return [__ws.current()?.id=== '$shell',text.includes('smoke-42'),text.length].join(' '); })(__ws.engines.get('$shell').term)")
until_has workspace "eval await __ws.call('host.clipboard', {})" 3 "smoke-42" && pass "Copy puts the terminal's selection on the clipboard" || fail "copy" "$selected"
js workspace "(await __ws.call('host.clipboard', {text: 'echo pasted-one\\necho pasted-two'}), 1)" >/dev/null
js workspace "(__ws.command('paste'), 1)" >/dev/null
until_has workspace "$(screen)" 5 "echo pasted-two" && ! ask workspace "$(screen)" | grep -qx "pasted-one" \
  && pass "Paste is a bracketed paste: both lines reach the prompt and nothing runs" || fail "paste"
js workspace "(__ws.engines.get('$shell').term.input('\\x03', true), 1)" >/dev/null
# An agent chosen from the agents collection starts in a shell of the workspace, which the core adopts.
until_has workspace "eval [...__ws.records.agents.keys()].join(',')" 10 "fixture" || fail "the agents collection lists the fixture agent"
js workspace "(__ws.startAgent('$project', 'fixture'), 1)" >/dev/null
adopted=$(js workspace "__ws.current().id")
until_has workspace "eval String([...__ws.records.sessions.values()].some(s=>s.adopted&&s.terminal_id==='$adopted'))" 10 "true" \
  && pass "a new session with an installed agent runs it in a shell of the workspace, where the core adopts it" || fail "an agent session"
# A terminal that belongs to no project, for signing an agent in.
js workspace "(__ws.newTerminal(__ws.LOOSE, {title: 'Sign in'}), 1)" >/dev/null
loose=$(js workspace "__ws.current().id")
until_has workspace "eval String(__ws.records.terminals.get('$loose')?.project_id)" 5 "null" \
  && until_has workspace "eval document.querySelector('.srow[data-id=\"$loose\"]')?.closest('.ws')?.querySelector('.name .lbl')?.textContent" 5 "Scratch" && pass "a sign-in terminal runs with no project and is listed in Scratch" || fail "a sign-in terminal"
new_task
short=$(js workspace "document.querySelector('.sheet #capture-input').clientHeight")
js workspace "(document.querySelector('.sheet #capture-input').focus(), document.execCommand('insertText', false, 'A thought typed in the composer needs room for a second line. '.repeat(4)), 1)" >/dev/null
until_has workspace "eval String(document.querySelector('.sheet #capture-input').clientHeight > $short)" 3 "true" \
  && [ "$(js workspace "(b => b.textContent + ' ' + b.disabled)(document.querySelector('.sheet .cap-row .key'))")" = "Start false" ] \
  && pass "The composer grows to fit a longer thought and keeps its Start key available" || fail "the project task field"
# “Routing”. The anchored destination picker opens via ⌘K in the top layer with no For later entry; Escape returns to its opener.
press workspace ".sheet #capture-input" k true >/dev/null
inside="(r => r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth)(document.querySelector('.places-list:popover-open').getBoundingClientRect())"
until_has workspace "text .sheet .places-list" 3 "project" && [ "$(js workspace "String($inside && !document.querySelector('.places-list [data-to=later]'))")" = true ] \
  && press workspace ".sheet #cap-find" Escape >/dev/null \
  && until_has workspace "eval String(!document.querySelector('.places-list:popover-open:not([inert])') && document.activeElement.id === 'capture-input')" 3 "true" \
  && pass "the destination list stays inside the window with no For later row and Escape returns to its opener" || fail "choosing a destination"
# "Open a folder…" in that list, pressed as WebKit presses a button (design/ui-directions/NOTES.md §13): the
# press takes no keyboard, and before, the field lost it, the list closed under the pointer and the click never
# landed. Here the press is the app's web view's own event (not a real pointer, which this check never moves): the list
# keeps the keyboard where it is, the click reaches the row, and the folder panel's answer (ALIGN52_PICK) is chosen.
press workspace ".sheet #capture-input" k true >/dev/null
pressed="(b => { const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true }); b.dispatchEvent(down); if (!down.defaultPrevented) document.activeElement?.blur(); return new Promise(r => setTimeout(() => { const row = [...document.querySelectorAll('.sheet .cap-list button')].find(x => x.textContent.includes('Open a folder')); if (row) (row.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })), row.click()); r(String(down.defaultPrevented) + ' ' + !!row); }, 50)); })([...document.querySelectorAll('.sheet .cap-list button')].find(x => x.textContent.includes('Open a folder')))"
until_has workspace "text .sheet .cap-list" 3 "Open a folder" && [ "$(js workspace "$pressed")" = "true true" ] \
  && until_has workspace "eval __speech.cap.dest + ' ' + document.activeElement?.id" 5 "$project capture-input" \
  && pass "a press on Open a folder… in the destination list keeps the keyboard, its click lands, and the folder the panel gives is where the thought goes" || fail "Open a folder… from the destination list" "$(js workspace "__speech.cap.dest + ' ' + document.activeElement?.id")"
js workspace "(__speech.cap.dest = undefined, __motion.redraw(), 1)" >/dev/null
js workspace "(document.querySelector('.sheet #capture-input').focus(), document.execCommand('selectAll'), document.execCommand('delete'), 1)" >/dev/null
js workspace "(__ws.dismiss(),1)" >/dev/null
js workspace "(__ws.command('new-task'), 1)" >/dev/null
until_has workspace "eval String(!!document.activeElement?.closest('#session-menu:popover-open') && !document.querySelector('.sheet'))" 3 true \
  && pass "New session opens the project and agent menu above the workspace" || fail "New session"
send "key workspace Escape"
js workspace "(__ws.focusSession('$shell'), __ws.command('bigger'), __ws.command('bigger'), 1)" >/dev/null
cell="(e => e.term.options.fontSize * 0.60205)(__ws.engines.get('$shell'))"
until_has workspace "eval String(__ws.layout('$project').sizes['$shell'] === __ws.engines.get('$shell').size && __ws.layout('$project').sizes['$shell'] > 14 && Math.abs($cell - 10) < 0.01)" 3 "true" \
  && pass "⌘+ enlarges the terminal's text by a whole pixel of cell width each time (8 to 10 in Hack), remembered in its layout" \
  || fail "text size"
# A program in front in the shell: closing its tab asks, naming it (the core's `terminal.runs`).
js workspace "(__ws.engines.get('$shell').term.input('sleep 600\\r', true), 1)" >/dev/null
until_has workspace "eval (await __ws.call('terminal.runs', {id: '$shell'})).what.join(',')" 5 "sleep 600" || fail "the core says what runs in the shell"
js workspace "(__ws.command('close-tab'), 1)" >/dev/null
until_has workspace "eval document.querySelector('.ending-row')?.getAttribute('aria-label')" 3 "sleep 600" && pass "the countdown names the running command" || fail "the countdown"
shot close-countdown workspace
ask workspace "click .ending-row .btn" >/dev/null
until_has workspace "eval (await __ws.call('terminal.runs', {id: '$shell'})).what.join(',')" 3 "sleep 600" || fail "Undo kept the process alive"
js workspace "(__ws.menu.dry=true, document.querySelector(\".tab[data-id='$shell']\").dispatchEvent(new MouseEvent('contextmenu',{bubbles:true})), __ws.choose('Move to sidebar'), 1)" >/dev/null
until_has workspace "eval document.querySelector('.row.s.bg')?.innerText" 3 "zsh" && pass "Move to sidebar keeps the process running" \
  || fail "the background row"
js workspace "(window.__kept = __ws.engines.get('$shell'), 1)" >/dev/null
[ "$(js workspace "String(!__ws.engines.get('$shell').element.isConnected && [...document.querySelectorAll('.surface')].every(s => s.querySelectorAll('.term:not([hidden])').length <= 1))")" = true ] \
  && pass "its terminal leaves the screen, and each pane shows one terminal" || fail "a backgrounded terminal stays on screen"
shot background workspace
ask workspace "click .row.s.bg" >/dev/null
until_has workspace "$(screen)" 5 "smoke-42" \
  && [ "$(ask workspace "eval __ws.records.terminals.get('$shell').state")" = running ] \
  && pass "restoring it from the sidebar shows its terminal with its history, the same process" || fail "restore from the sidebar"
[ "$(js workspace "String(__ws.engines.get('$shell') === window.__kept && __ws.engines.get('$shell').resumed > 0 && __ws.engines.get('$shell').gaps === 0)")" = true ] \
  && pass "the restored tab continued from where its stream stopped, with no reset" || fail "continue without a reset"
terminals=$(ask workspace "eval __ws.records.terminals.size")
js workspace "(__ws.command('close-tab'), 1)" >/dev/null
until_has workspace "text .ending-row" 3 "Close now" || fail "the close countdown again"
press workspace ".ending-row button" Backspace true >/dev/null
until_has workspace "eval __ws.records.terminals.get('$shell').state" 5 "exited" && pass "⌘⌫ stops the session" || fail "stop"
sleep 1.5
gone="(l => !__ws.L.tabs(l).includes('$shell') && !l.background.includes('$shell'))"
[ "$(js workspace "String($gone(__ws.layout('$project')) && $gone(__ws.records.layouts.get('$project').tree))")" = true ] \
  && pass "a stopped session leaves the layout, in the page and in the core's record" || fail "the stopped session left the layout"
# A shell with nothing running in it closes at once, by its key and by its row's cross in the sidebar, and ends.
for how in key cross; do
  idle=$(js workspace "__ws.newTerminal('$project')")
  until_has workspace "eval (await __ws.call('terminal.runs', {id: '$idle'})).state" 8 "idle" || fail "the core says a new shell is idle"
  if [ "$how" = key ]; then js workspace "(__ws.focusSession('$idle'), __ws.command('close-tab'), 1)" >/dev/null
  else ask workspace "click .srow[data-id='$idle'] > .x" >/dev/null; fi
  sleep 0.5
  [ "$(js workspace "String(!__ws.ui.sheet && !__ws.L.tabs(__ws.layout('$project')).includes('$idle') && !__ws.layout('$project').background.includes('$idle'))")" = true ] \
    && until_has workspace "eval __ws.records.terminals.get('$idle').state" 5 "exited" \
    && pass "closing a shell with nothing running in it by its $how asks nothing, takes its tab away and ends it" || fail "closing an idle shell by its $how" "$(ask workspace "text .sheet")"
done
terminals=$(ask workspace "eval __ws.records.terminals.size")

# The terminal's font, size and line height are the core's preferences: every terminal takes them at once.
send 'call put {"c":"prefs","id":"terminal_size","patch":16}' 'call put {"c":"prefs","id":"terminal_line_height","patch":120}'
js workspace "(__ws.command('new-terminal'),1)" >/dev/null
# Measure the font the native WebView actually selected, including a fallback face.
sized="(size,height) => { const all=[...__ws.engines.values()]; return all.length>0 && all.every(e=>{const o=e.term.options,g=document.createElement('canvas').getContext('2d');g.font='100px '+o.fontFamily;const cell=g.measureText('M').width/100;return Math.abs(o.fontSize*cell-Math.round(size*cell))<0.01 && o.lineHeight===height;}); }"
until_has workspace "eval String(($sized)(16,1.2))" 5 "true" \
  && send 'call delete {"c":"prefs","id":"terminal_size"}' 'call delete {"c":"prefs","id":"terminal_line_height"}' \
  && until_has workspace "eval String(($sized)(14,1))" 5 "true" \
  && pass "the terminal's size and line height are the core's preferences, taken at once in cells of whole pixels, and deleting them restores Default" || fail "the terminal preferences"
fi

if part "The sidebar's slide, and scrolling without bars"; then
# Judged from the page's own frames: the content's left edge and the title move the whole way with the sidebar's edge
# and end where they rest; the terminal beside it keeps its columns until the slide is over and is fitted once.
judge() { python3 -c '
import json, sys
d = json.loads(sys.argv[1]); f = d["frames"]; xs = [a[0] for a in f]; ts = [a[1] for a in f]; way = 1 if xs[-1] > xs[0] else -1
steps = [way * (b - a) for a, b in zip(xs, xs[1:])]
# The 140 ms exit covers the same distance in fewer frames than the 440 ms entrance.
# Its last moving steps must ease down, with a final step shorter than its average step.
moving = [n for n in steps if n > 0.1]
tail = moving[-3:]
settles = len(tail) == 3 and tail[2] <= tail[1] + 1 and tail[1] <= tail[0] + 1 and tail[-1] < sum(moving) / len(moving)
ends = settles if way < 0 else max(steps[len(steps) * 2 // 3:] or [0]) < 24
ok = ends and len(f) >= 6 and abs(xs[-1] - xs[0]) > 200 and min(steps) > -0.6 and abs(xs[-1] - d["rest"][0]) < 0.6 and abs(ts[-1] - d["rest"][1]) < 0.6
print("ok" if ok else "frames %d, from %s to %s, rests at %s, title %s rests %s, last steps %s" % (len(f), xs[0], xs[-1], d["rest"][0], ts[-1], d["rest"][1], steps[-4:]))' "$1"; }
js workspace "(__ws.show('$project'), 1)" >/dev/null
sleep 0.5
# With reduced motion the sidebar does not slide: the content stands where it rests from the first frame.
still() { python3 -c '
import json, sys
d = json.loads(sys.argv[1]); x, t = d["frames"][0]
print("ok" if [x, t] == d["rest"] else "first at %s, title %s; rests at %s" % (x, t, d["rest"]))' "$1"; }
if [ "$(js workspace "String(document.hidden)")" = true ]; then
  pass "the sidebar's slide: the window is covered, so nothing moves to judge"
elif [ "$reduced" = true ]; then
  cols="$(js workspace "__ws.engines.get(__ws.current().id).term.cols")"
  shut="$(still "$(js workspace "JSON.stringify(await __ws.slide())")")"
  sleep 0.4
  wider="$(js workspace "__ws.engines.get(__ws.current().id).term.cols")"
  open="$(still "$(js workspace "JSON.stringify(await __ws.slide())")")"
  sleep 0.4
  [ "$shut" = ok ] && [ "$open" = ok ] && [ "$wider" -gt "$cols" ] && [ "$(js workspace "__ws.engines.get(__ws.current().id).term.cols")" = "$cols" ] \
    && [ "$(js workspace "String(__ws.ui.sidebar && !__ws.ui.slide && !!document.querySelector('.side'))")" = true ] \
    && pass "with reduced motion the sidebar shuts and opens at once, the content and the title where they rest from the first frame, and the terminal beside it is fitted after" \
    || fail "the sidebar without its slide" "shut: $shut; open: $open; columns $cols, $wider"
else
  cols="$(js workspace "__ws.engines.get(__ws.current().id).term.cols")"
  out="$(js workspace "JSON.stringify(await __ws.slide())")"; shut="$(judge "$out")"
  sleep 0.4
  wider="$(js workspace "__ws.engines.get(__ws.current().id).term.cols")"
  back="$(js workspace "JSON.stringify(await __ws.slide())")"; open="$(judge "$back")"
  sleep 0.4
  [ "$shut" = ok ] && [ "$open" = ok ] && [ "$wider" -gt "$cols" ] && [ "$(js workspace "__ws.engines.get(__ws.current().id).term.cols")" = "$cols" ] \
    && [ "$(js workspace "String(__ws.ui.sidebar && !__ws.ui.slide && !!document.querySelector('.side'))")" = true ] \
    && pass "the sidebar slides shut and open with the content and the title moving with its edge the whole way and ending where they rest, and the terminal beside it is fitted once the slide is over" \
    || fail "the sidebar's slide" "shut: $shut; open: $open; columns $cols, $wider"
fi
# No scroller shows a bar, in either page: none has a width for one, and each says which way there is more instead.
bars="[...document.querySelectorAll('*')].filter(e => { const s = getComputedStyle(e); return /auto|scroll/.test(s.overflowY + s.overflowX) && (s.scrollbarWidth !== 'none' || e.offsetWidth - e.clientWidth - parseFloat(s.borderLeftWidth) - parseFloat(s.borderRightWidth) > 0.5); }).map(e => e.tagName + '.' + e.className).join(' ')"
js workspace "(__ws.show('statistics'), 1)" >/dev/null
sleep 0.3
# A sheet taller than the window: it says there is more below, then, scrolled to its end, more above.
js workspace "(__ws.open({ kind: 'settings', at: 'about' }), 1)" >/dev/null
more="document.querySelector('.set-pane').dataset.more"
[ -z "$(js workspace "$bars")" ] && until_has workspace "eval $more" 3 "down" \
  && js workspace "(document.querySelector('.set-pane').scrollTop = 9999, 1)" >/dev/null && until_has workspace "eval $more" 3 "up" \
  && pass "no scroller in either page shows a bar; one with more beyond an edge says which, for its content to dissolve there" || fail "scrolling without bars" "$(js workspace "$bars") $(js workspace "$more")"
# Settings is one sheet with its sections at its left: a section by its key, the arrows in the list, and it is the
# window's: on the window's centre with the sidebar open. ⌘W closes it, as it closes whatever is in front.
at="__ws.ui.sheet?.at + ' ' + document.querySelector('.set-nav [aria-selected=true]')?.textContent.replace(/[^A-Za-z]/g, '') + ' ' + document.activeElement?.id"
press workspace ".sheet" 2 true >/dev/null
until_has workspace "eval $at" 3 "agents Agents" && js workspace "(document.querySelector('#set-tab-agents').focus(), 1)" >/dev/null && press workspace "#set-tab-agents" ArrowDown >/dev/null \
  && until_has workspace "eval $at" 3 "models Models set-tab-models" \
  && [ "$(js workspace "(s => String(__ws.ui.sidebar && Math.abs((s.left + s.right) / 2 - innerWidth / 2) <= 0.5 && !document.querySelector('.wake canvas')))(document.querySelector('.sheet').getBoundingClientRect())")" = true ] \
  && pass "Settings is one sheet on the window's centre, the sidebar open: ⌘2 shows Agents, the arrows move through its sections with the keyboard (Models follows), and no glyphs are shed as it comes" || fail "Settings' sections" "$(js workspace "$at")"
js workspace "(__ws.open({ kind: 'settings', at: 'projects' }), 1)" >/dev/null
until_has workspace "eval $at" 3 "projects Projects" && shot settings-projects workspace || fail "Settings › Projects" "$(js workspace "$at")"
js workspace "(__ws.command('close-tab'), 1)" >/dev/null
until_has workspace "eval String(__ws.ui.sheet)" 3 "null" && pass "⌘W closes the sheet in front" || fail "⌘W with a sheet open"
fi

if part "Settings: what Return does, the two keys on one recorder, how long thoughts are kept, the terminal's switches, text size"; then
# A key pressed on the recorder in row `$1`, as the keyboard would: `$2` its code, then which modifiers are held.
record() {
  js workspace "(r => (r.querySelector('.rec[aria-pressed=false]')?.click(), 1))($(setting "$1"))" >/dev/null
  sleep 0.3
  js workspace "(r => (r.querySelector('.rec').dispatchEvent(new KeyboardEvent('keydown', { key: '${2#Key}', code: '$2', ctrlKey: ${3:-false}, altKey: ${4:-false}, shiftKey: ${5:-false}, metaKey: ${6:-false}, bubbles: true, cancelable: true })), 1))($(setting "$1"))" >/dev/null
  sleep 0.6
}
key_row() { echo "eval (r => [r.querySelector('.rec kbd')?.textContent ?? 'no key', r.querySelector('.rec').getAttribute('aria-pressed'), document.querySelector('.sheet .sh-hint [data-sign=refused]')?.textContent ?? ''].join(' | '))($(setting "$1"))"; }

pref() { echo "eval JSON.stringify(__ws.records.prefs.get('$1')?.value ?? null)"; }
js workspace "(__ws.show('statistics'), __ws.open({ kind: 'settings', at: 'thoughts' }), 1)" >/dev/null
until_has workspace "text .set-pane" 5 "Return key when writing a task" || fail "the Thoughts section shows its rows"
# Return: as set, the Composer's key says what sends, and the field does it.
choose_in "Return key when writing a task" "Starts a new line"
until_has workspace "$(pref return_sends)" 3 "false" && foot_of "Return key when writing a task" >/dev/null \
  && until_has workspace "eval document.querySelector('.sheet .sh-hint')?.textContent" 3 "Command-Return sends it; in a reply to an agent, Return always sends." \
  || fail "Return starts a new line, once chosen"
new_task
js workspace "(document.querySelector('.sheet #capture-input').focus(), document.execCommand('selectAll'), document.execCommand('delete'), document.execCommand('insertText', false, 'see whether return sends'), 1)" >/dev/null
key_cap="$(js workspace "document.querySelector('.sheet .capture .key .key-ret')?.textContent ?? ''")"
before=$(js workspace "__ws.records.thoughts.size")
press workspace ".sheet #capture-input" Enter >/dev/null
sleep 0.6
held="$(js workspace "document.querySelector('.sheet #capture-input').value + ' ' + (__ws.records.thoughts.size - $before)")"
press workspace ".sheet #capture-input" Enter true >/dev/null
until_has workspace "eval __speech.cap.draft + '|' + (__ws.records.thoughts.size - $before)" 5 "|1" && [ "$held" = "see whether return sends 0" ] && [ "$key_cap" = "⌘" ] \
  && pass "with Return set to start a new line, Return sends nothing and ⌘Return sends the thought; the Composer's key shows ⌘ with Return" || fail "Return as a preference" "$held | $key_cap"
js workspace "(async () => { const t = [...__ws.records.thoughts.values()].find((x) => x.text === 'see whether return sends'); if (t) { const sid = t.session_id, tid = sid && __ws.records.sessions.get(sid)?.terminal_id; await __ws.call('thought.stop', { id: t.id }).catch(() => 0); if (tid) { await __ws.call('terminal.stop', { id: tid }).catch(() => 0); __ws.focusSession(tid); __ws.command('close-tab'); } await __ws.call('delete', { c: 'thoughts', id: t.id }).catch(() => 0); } return 1; })()" >/dev/null
send 'call delete {"c":"prefs","id":"return_sends"}'
new_task
until_has workspace "eval String(document.querySelector('.sheet .capture .key .key-ret').textContent)" 3 "" || fail "Return sends again"
# The keyboard's own names: a Mac's web view cannot say what a key prints, so the host does, from the layout in use.
layout="$(js workspace "__ws.call('host.layout', {}).then((m) => [[...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].every((c) => [...(m['Key' + c] ?? '')].length === 1), [...'0123456789'].every((d) => m['Digit' + d]), Object.keys(m).length].join(' '))")"
case "$layout" in "true true "*) pass "the host says what each key prints in the keyboard layout in use, by its place ($(echo "$layout" | cut -d' ' -f3) keys): the names of keys bound by their place" ;; *) fail "the keyboard layout from the host" "$layout" ;; esac
# The capture key: recorded, refused by the rule in its own sentence, registered with the system, and back to the default.
js workspace "(__ws.open({ kind: 'settings', at: 'thoughts' }), 1)" >/dev/null
until_has workspace "$(key_row "Key to start a session, from any app")" 5 "| false |" || fail "the capture key's row"
at_start="$(ask workspace "$(key_row "Key to start a session, from any app")")"
record "Key to start a session, from any app" KeyK
bare="$(ask workspace "$(key_row "Key to start a session, from any app")")"
record "Key to start a session, from any app" Space false false false true
kept="$(ask workspace "$(key_row "Key to start a session, from any app")")"
case "$bare|$kept" in *"A shortcut needs Control, Option (Alt) or Command (the Windows key) held with its key."*"|"*"The system keeps that combination for itself."*) pass "a bare key and a combination the system keeps are refused in the Settings foot, and the key in use stays (${at_start%% |*})" ;; *) fail "the recorder's refusals" "$bare || $kept" ;; esac
shot settings-key-refused workspace
js workspace "(r => (r.querySelector('.rec').click(), 1))($(setting "Key to start a session, from any app"))" >/dev/null
sleep 0.3
js workspace "(r => (r.querySelector('.rec').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })), 1))($(setting "Key to start a session, from any app"))" >/dev/null
until_has workspace "eval $(setting "Key to start a session, from any app").querySelector('.rec').getAttribute('aria-pressed') + ' ' + __ws.ui.sheet?.kind" 3 "false settings" \
  && pass "Escape leaves the recorder and changes nothing; the sheet stays" || fail "Escape in the recorder"
record "Key to start a session, from any app" F9 true true true
until_has workspace "$(key_row "Key to start a session, from any app")" 5 "⌃⌥⇧F9 | false | " && until_has workspace "$(pref capture_key)" 3 '"code":"F9"' \
  && [ "$(js workspace "__ws.call('host.capture_key', {}).then((r) => r.key?.code)")" = F9 ] && grep -q '"event":"capture-key".*"code":"F9".*"ok":true\|"event":"capture-key".*"ok":true.*"code":"F9"' "$log" \
  && pass "a combination pressed in the recorder is asked of the system through the host, registered, stored as the preference and shown as the key in use (⌃⌥⇧F9)" || fail "a capture key of the person's own" "$(ask workspace "$(key_row "Key to start a session, from any app")")"
shot settings-key-own workspace
js workspace "(r => ([...r.querySelectorAll('.btn')].find((b) => b.textContent === 'Use ⌃⌥Space').click(), 1))($(setting "Key to start a session, from any app"))" >/dev/null
sleep 1
back="$(ask workspace "$(key_row "Key to start a session, from any app")")"
case "$back" in
  "⌃⌥Space | false | ") [ "$(ask workspace "$(pref capture_key)")" = null ] && pass "Use ⌃⌥Space registers the system's own key again and removes the preference" || fail "back to the default key" "$back" ;;
  *"That key is taken by the system or another app."*) [ "$(js workspace "__ws.call('host.capture_key', {}).then((r) => r.key?.code)")" = F9 ] \
    && pass "the default key is held by another app on this Mac: the recorder says so in the host's words, and the key that was registered goes on working (⌃⌥⇧F9)" || fail "a taken key leaves the old one" "$back" ;;
  *) fail "back to the default key" "$back" ;;
esac
shot settings-key-default workspace
# Opening at login: a check's run never asks the system, and its row says so.
until_has workspace "eval (r => r ? r.querySelector('.v')?.textContent + ' | ' + r.querySelectorAll('[role=switch]').length : 'none')($(setting "Open Align52 when the computer starts"))" 5 \
  "Unavailable in a test build | 0" && foot_of "Open Align52 when the computer starts" | grep -q "This copy runs for a check, so it never opens by itself." && [ "$(js workspace "__ws.call('host.login', { on: true }).then(() => 'took it', (e) => e.message)")" = "A check's run never opens by itself" ] \
  && ! grep -q '"event":"login"' "$log" \
  && pass "opening at login: the host never asks the system in a check's run, refuses to be set, and the row says why with no switch" || fail "opening at login in a check's run" "$(js workspace "__ws.call('host.login', {}).then(JSON.stringify)")"
# The keys that answer a question from any app: recorded through the host as the capture key is, refused when one
# would be another of Align52's keys, and back to the system's own. (No, whose key is N on the usual layouts, where Y
# is Z on a German one.)
until_has workspace "$(key_row "Key to answer No, from any app")" 5 "⌃⌥N | false | " || fail "the No key's row"
# (The capture key as it is now: the system's own, or ⌃⌥⇧F9 where another app on this Mac holds that.)
read -r code control alt shift meta <<< "$(js workspace "__ws.call('host.capture_key', {}).then((r) => [r.key.code, r.key.control, r.key.alt, r.key.shift, r.key.meta].join(' '))")"
record "Key to answer No, from any app" "$code" "$control" "$alt" "$shift" "$meta"
until_has workspace "$(key_row "Key to answer No, from any app")" 3 "Align52 already uses that combination to start a task." || fail "the capture key refused as the No key" "$(ask workspace "$(key_row "Key to answer No, from any app")")"
record "Key to answer No, from any app" F8 true true true
until_has workspace "$(key_row "Key to answer No, from any app")" 5 "⌃⌥⇧F8 | false | " && until_has workspace "$(pref no_key)" 3 '"code":"F8"' \
  && [ "$(js workspace "__ws.call('host.answer_key', {}).then((r) => r.no?.code + ' ' + r.question?.code + ' ' + r.yes?.code)")" = "F8 KeyJ KeyY" ] \
  && grep -q '"event":"answer-keys".*"code":"F8"' "$log" \
  && pass "an answer key pressed in its recorder is asked of the system through the host, stored as its preference and in use at once (⌃⌥⇧F8 for No)" || fail "a No key of the person's own" "$(ask workspace "$(key_row "Key to answer No, from any app")")"
shot settings-answer-key workspace
js workspace "(r => ([...r.querySelectorAll('.btn')].find((b) => b.textContent === 'Use ⌃⌥N').click(), 1))($(setting "Key to answer No, from any app"))" >/dev/null
sleep 1
back="$(ask workspace "$(key_row "Key to answer No, from any app")")"
case "$back" in
  "⌃⌥N | false | ") [ "$(ask workspace "$(pref no_key)")" = null ] && pass "Use ⌃⌥N gives No the system's own key again and removes the preference" || fail "the No key's default" "$back" ;;
  *"That key is taken by the system or another app."*) [ "$(ask workspace "$(pref no_key)")" != null ] \
    && pass "⌃⌥N is held by another app on this Mac now (the person's own Align52 holds it while its question waits): the recorder says so, and ⌃⌥⇧F8 stays" || fail "a taken No key" "$back" ;;
  *) fail "the No key's default" "$back" ;;
esac
# Checking for new versions: a build made here never does, says so and has no switch; nothing else leaves for it.
js workspace "(__ws.open({ kind: 'settings', at: 'about' }), 1)" >/dev/null
until_has workspace "eval (r => r.querySelector('.v').textContent + ' | ' + r.querySelectorAll('[role=switch]').length)($(setting "Check for new versions"))" 5 "Not for this copy | 0" \
  && until_has workspace "eval $(setting "Anything else").querySelector('.v').textContent" 3 "Nothing" \
  && pass "a build made here never checks for new versions, says so with no switch, and About's Anything else says Nothing" || fail "Check for new versions in a build made here"
js workspace "(__ws.open({ kind: 'settings', at: 'thoughts' }), 1)" >/dev/null
# When finished thoughts are deleted.
choose_in "Delete finished tasks after" "30 days"
until_has workspace "$(pref keep_days)" 3 "30" && foot_of "Delete finished tasks after" | grep -q "Tasks you have read go that long after they finish, with their answers and terminal history; anything waiting for you stays." \
  && choose_in "Delete finished tasks after" "Never" && until_has workspace "$(pref keep_days)" 3 "0" \
  && pass "when finished thoughts are deleted is one choice, which says that their answers and terminal history go too and that nothing waiting goes" || fail "keep_days"
# The hold-to-talk key: the same recorder, a plain preference the core holds to the rule; every hint follows it.
js workspace "(__ws.open({ kind: 'settings', at: 'voice' }), 1)" >/dev/null
until_has workspace "$(key_row "Key to hold while you talk")" 5 "⌥Space | false | " || fail "the hold-to-talk row"
record "Key to hold while you talk" Space
until_has workspace "$(key_row "Key to hold while you talk")" 3 "A shortcut needs Control" || fail "a bare talk key is refused by the core"
record "Key to hold while you talk" KeyT true
until_has workspace "$(key_row "Key to hold while you talk")" 3 "⌃T | false | " && new_task && until_has workspace "text .sheet .mic kbd" 3 "⌃T" \
  && pass "the hold-to-talk key is recorded the same way and stored as its preference; a bare key is refused in the core's sentence; the Composer's microphone and Settings name the new key at once" || fail "the hold-to-talk key" "$(ask workspace "$(key_row "Key to hold while you talk")")"
js workspace "(__ws.open({kind:'settings',at:'voice'}),1)" >/dev/null
shot settings-voice workspace
js workspace "(r => ([...r.querySelectorAll('.btn')].find((b) => b.textContent === 'Use ⌥Space').click(), 1))($(setting "Key to hold while you talk"))" >/dev/null
until_has workspace "$(key_row "Key to hold while you talk")" 3 "⌥Space | false | " && [ "$(ask workspace "$(pref talk_key)")" = null ] || fail "the talk key's default"
# The terminal's two switches, taken by open terminals at once. (A run of --only that opened none has none to take them.)
js workspace "(__ws.open({ kind: 'settings', at: 'terminal' }), 1)" >/dev/null
if [ -n "$only" ] && [ -z "${shell:-}" ]; then echo "NOTE  no terminal is open in this run of --only: the terminal's switches and its scrollback are not tried"; else
opts="(e => e.term.options.drawBoldTextInBrightColors + ' ' + e.term.options.minimumContrastRatio)([...__ws.engines.values()][0])"
until_has workspace "eval $opts" 3 "true 4.5" || fail "the terminals' defaults"
js workspace "(document.querySelectorAll('.set-pane .switch').forEach((s) => s.click()), 1)" >/dev/null
until_has workspace "eval $opts" 3 "false 1" && js workspace "(document.querySelectorAll('.set-pane .switch').forEach((s) => s.click()), 1)" >/dev/null && until_has workspace "eval $opts" 3 "true 4.5" \
  && pass "the terminal's two switches (bold text in bright colours, text kept readable) reach every open terminal at once, and back" || fail "the terminal's switches" "$(js workspace "$opts")"
fi
# Text size: a scale on the type roles of both pages.
js workspace "(__ws.open({ kind: 'settings', at: 'appearance' }), 1)" >/dev/null
sizes="[getComputedStyle(document.body).fontSize, getComputedStyle(document.body).lineHeight, document.documentElement.dataset.text].join(' ')"
choose_in "Text size" "Large"
until_has workspace "eval $sizes" 3 "15px 21px large" || fail "large text in both pages" "$(js workspace "$sizes")"
shot settings-large workspace
choose_in "Text size" "Small"
until_has workspace "eval $sizes" 3 "12px 17px small" && choose_in "Text size" "Default" \
  && until_has workspace "eval $sizes" 3 "13px 18px default" \
  && pass "text size scales the type roles of the workspace: small, default, large" || fail "text size" "$(js workspace "$sizes")"
js workspace "(__ws.dismiss(), 1)" >/dev/null
# The terminal: scrolled back, a pill says how many lines are below and returns to the end.
if [ -z "$only" ] || [ -n "${shell:-}" ]; then
scrollterm="$(js workspace "[...__ws.records.terminals.values()].find(t => t.project_id === '$project' && t.state === 'running')?.id ?? ''")"
js workspace "(__ws.focusSession('$scrollterm'), 1)" >/dev/null
until_has workspace "eval __ws.current()?.id" 5 "$scrollterm" >/dev/null
pill="__ws.engines.get('$scrollterm').element.querySelector('.term-more')"
js workspace "(t => new Promise(done => t.write(Array.from({ length: 300 }, (_, i) => 'line ' + i).join('\r\n'), () => (t.scrollLines(-120), done(1)))))(__ws.engines.get('$scrollterm').term)" >/dev/null
until_has workspace "eval $pill.hidden + ' ' + $pill.textContent" 3 "false ↓ 120 lines⌘↓" && js workspace "($pill.click(), 1)" >/dev/null \
  && until_has workspace "eval String($pill.hidden && (b => b.viewportY === b.baseY)(__ws.engines.get('$scrollterm').term.buffer.active))" 3 "true" \
  && pass "a terminal scrolled back shows no bar: a pill says how many lines are below, and a click on it returns to the end" || fail "the terminal's scrollback" "$(js workspace "$pill.hidden + ' ' + $pill.textContent")"
fi
fi

if part "Automatically kept work and Discard"; then
fixture_project || { fail "the fixture folder opens"; exit 1; }
kept_id=$(js workspace "__ws.uuid7()")
js workspace "__ws.call('put',{c:'projects',id:'$project',patch:{isolate:'always'}})" >/dev/null
js workspace "__ws.call('thought.capture',{id:'$kept_id',project_id:'$project',agent:'fixture-silent',source:'typed',strokes:[],text:'write:kept.txt:hello'})" >/dev/null
until_has workspace "eval __ws.records.thoughts.get('$kept_id')?.workdir?.changes" 40 kept && [ "$(cat "$tmp/project/kept.txt")" = hello ] \
  && pass "the idle task's change was kept in the project" || fail "keeping an idle task's change"
js workspace "(__ws.open({kind:'settle',thought:'$kept_id'}),1)" >/dev/null
until_has workspace "text .sheet" 5 "Discard the changes" && ask workspace "click .sheet .danger" >/dev/null \
  && until_has workspace "eval __ws.records.thoughts.get('$kept_id')?.workdir?.changes" 40 discarded && [ ! -e "$tmp/project/kept.txt" ] \
  && pass "Discard reversed the kept change" || fail "discarding the kept file"
js workspace "__ws.call('put',{c:'projects',id:'$project',patch:{isolate:'never'}})" >/dev/null
fi

field="document.querySelector('.sheet #capture-input')"
# Types a thought in the project Composer and sends it; `clear_field` empties the field.
home_says() { js workspace "($field.focus(), document.execCommand('selectAll'), document.execCommand('insertText', false, '$1'), 1)" >/dev/null; send "key workspace Enter"; }
clear_field() { js "${1:-workspace}" "(document.querySelector('#capture-input').focus(), document.execCommand('selectAll'), document.execCommand('delete'), 1)" >/dev/null; }
thoughts() { js workspace "__ws.records.thoughts.size"; }
if part "Models and switching project by name"; then
js workspace "(__ws.open({kind:'settings',at:'models'}), 1)" >/dev/null
until_has workspace "text .settings" 5 "Local model" && until_has workspace "text .settings" 5 "Agents on the local model" \
  && pass "Models shows the local model and its agent choices" || fail "Models settings"
js workspace "(__ws.dismiss(),__ws.show('statistics'),1)" >/dev/null
count=$(thoughts)
new_task && home_says "project"
until_has workspace "eval __ws.ui.view" 5 "$project" && [ "$(thoughts)" = "$count" ] \
  && pass "a project name switches the window without making a task" || fail "switch project by name"
js workspace "(__ws.show('statistics'),1)" >/dev/null
fi

if part "Voice: a speech service chosen, a thought spoken, a failure, and cancel (a tone made in the page; no microphone)"; then
tone() { js "${1:-workspace}" "(__speech.talk.source = 'tone')" >/dev/null; }
mic_down() { js workspace "(window.smokePress = performance.now(), document.querySelector('.sheet .mic').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerId: 1 })), 1)" >/dev/null; }
mic_up() { js workspace "(window.smokeHold = (performance.now() - smokePress) / 1000, document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })), 1)" >/dev/null; }
listening() {
  until_has workspace "eval String($field?.placeholder === 'Listening' && document.querySelector('.sheet .hear')?.dataset.phase === 'recording')" 5 true
}
quiet() { until_has "${1:-workspace}" "eval String(__speech.live()) + ' ' + __records_size()" 5 "false 0"; }
js workspace "(window.__records_size = () => __ws.records.dictations.size, 1)" >/dev/null
send 'call delete {"c":"prefs","id":"speech_by"}'
until_has workspace "eval String(__ws.records.prefs.has('speech_by'))" 3 "false" || fail "no speech service is chosen"
# Without a service the microphone brings the welcome's last step (nothing of it under the Composer), which says what on this
# Mac needs, as Voice in Settings does; Escape leaves it for Home.
js workspace "(__ws.show('statistics'), 1)" >/dev/null
new_task && until_has workspace "eval String(!!document.querySelector('.sheet .mic'))" 5 "true" && ask workspace "click .sheet .mic" >/dev/null
until_has workspace "eval __ws.ui.sheet?.kind + ' ' + __ws.ui.sheet?.at" 5 "settings voice" && ask workspace "text .settings" | grep -q "Needs a model first" \
  && pass "with speech unconfigured the microphone opens Voice settings and shows the required model" || fail "voice with nothing set up"
choose_in "Where your speech becomes text" "At a speech service"
until_has workspace "text .sheet" 3 "Data sent to" || fail "the speech sheet opens"
js workspace "(document.querySelectorAll('.terms .seg button')[2].click(), 1)" >/dev/null
sleep 0.3
js workspace "((a, m) => (a.focus(), document.execCommand('insertText', false, 'http://127.0.0.1:$port'), m.focus(), document.execCommand('insertText', false, 'fixture-speech'), 1))(...document.querySelectorAll('.terms input.wide'))" >/dev/null
until_has workspace "text .sheet" 3 "without encryption" && sheet="$(ask workspace "text .sheet")" \
  && echo "$sheet" | grep -q "The recording: what the microphone heard" && echo "$sheet" | grep -q "http://127.0.0.1:$port/v1/audio/transcriptions" && echo "$sheet" | grep -q "at most 5 min" \
  && [ "$(js workspace "String(__ws.records.prefs.has('speech_by'))")" = false ] \
  && pass "choosing a service shows its address and model, exactly what is sent and where, the five-minute limit, and a warning for an address that is not https, before anything is stored" || fail "the speech sheet" "$(echo "${sheet:-}" | tr '\n' '|' | cut -c1-300)"
shot speech-terms workspace
press workspace ".sheet" Enter >/dev/null
until_has workspace "eval JSON.stringify(__ws.records.prefs.get('speech_by')?.value)" 5 "{\"server\":\"http://127.0.0.1:$port\",\"model\":\"fixture-speech\"}" \
  && until_has workspace "text .settings" 3 "By 127.0.0.1:$port, fixture-speech" && pass "Allow writes the preference for that server and model, and Settings says where speech is turned into text" || fail "allowing a speech service"
# A key is only ever written: once stored, all that shows is that one is, and Remove.
js workspace "((k) => (k.focus(), document.execCommand('insertText', false, 'fixture-key-not-real'), k.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })), 1))(document.querySelector('.settings input[type=password]'))" >/dev/null
until_has workspace "text .settings" 5 "Saved in the keychain" && [ "$(js workspace "String(document.body.innerHTML.includes('fixture-key-not-real')) + ' ' + JSON.stringify(__ws.records.prefs.get('keys')?.value)")" = "false [\"http://127.0.0.1:$port\"]" ] \
  && js workspace "([...document.querySelectorAll('.settings .btn')].find(b => b.textContent === 'Remove').click(), 1)" >/dev/null \
  && until_has workspace "eval JSON.stringify(__ws.records.prefs.get('keys')?.value ?? [])" 5 "[]" \
  && pass "a key is written and never shown: Settings says it is saved in the keychain, and Remove takes it away" || fail "the key field"
language() { js workspace "([...document.querySelectorAll('.settings [role=menuitemcheckbox]')].find(b => b.textContent === '$1').click(), 1)" >/dev/null; }
js workspace "(document.querySelector('.settings button[aria-label=\"Languages you speak\"]').click(),1)" >/dev/null
language German
until_has workspace "eval JSON.stringify(__ws.records.prefs.get('speech_languages')?.value)" 3 '["de"]' && language English
until_has workspace "eval JSON.stringify(__ws.records.prefs.get('speech_languages')?.value)" 3 '["de","en"]' && pass "the languages spoken are a small choice, German and English first" || fail "the languages"
js workspace "(__ws.dismiss(), __ws.show('statistics'), 1)" >/dev/null
# A thought spoken into the empty Composer: the wave follows the level the core hears, and letting go sends it.
before=$(thoughts)
tone
echo "Make the header stay on one line in project" > "$tmp/says"
: > "$tmp/speech.log"
new_task
js workspace "($field.focus(), 1)" >/dev/null
mic_down
listening && until_has workspace "eval String(__speech.live() && [...__ws.records.dictations.values()][0]?.level > 20 && __ws.ui.voice && Number(document.querySelector('.sheet .lvl')?.style.getPropertyValue('--l')) > 0.2)" 5 "true" \
  && pass "holding the microphone records: the field says Listening, its meter follows the level the core hears, and the motion listens" || fail "recording" "$(js workspace "JSON.stringify([__speech.live(), [...__ws.records.dictations.values()], __ws.ui.voice, __speech.talk])" | cut -c1-300)"
shot recording workspace
sleep 1.2
mic_up
until_has workspace "eval [...__ws.records.thoughts.values()].find(t => t.source === 'voice')?.text + ' ' + __speech.live() + ' ' + __ws.records.dictations.size" 10 "Make the header stay on one line in project false 0" \
  && until_has workspace "$(thought 'Make the header stay on one line in project' phase)" 5 "working" \
  && pass "letting go starts the spoken task in its project" || fail "a spoken thought"
heard="$(tail -1 "$tmp/speech.log")"
echo "$heard" | python3 -c 'import sys; p, rate, ch, bits, s, peak, hz = sys.stdin.read().split(); sys.exit(0 if (p, rate, ch, bits) == ("/v1/audio/transcriptions", "16000", "1", "16") and 1.0 < float(s) <= float(sys.argv[1]) + 0.5 and int(peak) > 3000 and 200 < float(hz) < 240 else 1)' "$(js workspace "smokeHold")" \
  && pass "the service was sent what the page recorded: 16 kHz, one channel, 16 bits, as long as it was held, with the tone in it ($heard)" || fail "the recording as the service got it" "$heard"
shot spoken-thought workspace
js workspace "(__ws.show('statistics'),1)" >/dev/null
before=$(thoughts)
# E while a new thought records ends it as its words: they are in the field to be edited, and nothing is captured.
new_task
js workspace "($field.focus(), 1)" >/dev/null
mic_down
until_has workspace "text .sheet .hear" 5 "Edit first" && [ "$(js workspace "document.querySelector('.sheet .hear kbd').textContent + ' ' + __speech.talk.kind")" = "E thought" ] \
  && pass "while a new thought is spoken the listening line says what letting go does and names the key that ends it as words: E, Edit first" || fail "the listening line names Edit first" "$(ask workspace "text .sheet .hear")"
sleep 1
js workspace "($field.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE', key: 'e', altKey: true, bubbles: true, cancelable: true })), 1)" >/dev/null
until_has workspace "eval $field.value + ' ' + __speech.live() + ' ' + __ws.records.dictations.size + ' ' + __ws.records.thoughts.size + ' ' + !document.querySelector('.sheet .way')" 10 "Make the header stay on one line in project false 0 $before true" \
  && pass "E ends a spoken thought as its words: they are in the field to edit, nothing was captured or placed, and no microphone or row is left" || fail "a spoken thought ended as words" "$(js workspace "$field.value + ' ' + JSON.stringify(__speech.talk) + ' ' + __ws.records.thoughts.size")"
mic_up
clear_field
# Into a field that holds text: the words arrive at the caret and nothing is sent.
js workspace "($field.focus(), document.execCommand('insertText', false, 'First this, then'), 1)" >/dev/null
echo "the header on one line" > "$tmp/says"
js workspace "($field.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', altKey: true, bubbles: true, cancelable: true })), 1)" >/dev/null
until_has workspace "text .sheet .hear" 5 "Release to insert words" || fail "holding ⌥Space in a field that holds text records for the field"
sleep 1
js workspace "(document.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', key: ' ', bubbles: true })), 1)" >/dev/null
until_has workspace "eval $field.value + ' ' + __speech.live() + ' ' + __ws.records.dictations.size + ' ' + __ws.records.thoughts.size" 10 "First this, then the header on one line false 0 $before" \
  && pass "⌥Space held in a field that holds text puts the words at its caret; nothing is sent, and no microphone or row is left" || fail "speech into a field" "$(js workspace "$field.value + ' ' + JSON.stringify(__speech.talk)")"
clear_field
# Escape cancels at any point: nothing is captured.
mic_down
listening || fail "the sheet starts recording before Escape"
press workspace ".sheet #capture-input" Escape >/dev/null
quiet && [ "$(thoughts)" = "$before" ] && [ "$(js workspace "String(!document.querySelector('.sheet .hear'))")" = true ] \
  && pass "Escape while recording cancels it: nothing is captured, and the microphone is off" || fail "cancel"
mic_up
# The service fails: the core's sentence as it is, and a way to dismiss it.
send "call put {\"c\":\"prefs\",\"id\":\"speech_by\",\"patch\":{\"server\":\"http://127.0.0.1:$port\",\"model\":\"fixture-fail\"}}"
until_has workspace "eval __ws.records.prefs.get('speech_by')?.value.model" 3 "fixture-fail" || fail "the failing service is chosen"
before=$(thoughts)
new_task
js workspace "($field.focus(), 1)" >/dev/null
mic_down
listening || fail "the sheet starts recording with the failing service"
sleep 1
mic_up
until_has workspace "text .sheet .way.failed" 10 "The speech service failed (500)" && ask workspace "text .sheet .way.failed" | grep -q "The model is on fire" && [ "$(js workspace "String(__speech.live())")" = false ] \
  && pass "a failed dictation shows the core's sentence as it is, with the microphone off" || fail "a failed dictation" "$(ask workspace "text .sheet .way.failed" | tr '\n' '|' | cut -c1-200)"
shot speech-failed workspace
js workspace "([...document.querySelectorAll('.sheet .way.failed button')].find(b => b.textContent.includes('Dismiss'))?.click(), 1)" >/dev/null
if quiet && [ "$(thoughts)" = "$before" ] && [ "$(js workspace "String(!document.querySelector('.sheet .way.failed'))")" = true ]; then
  pass "Dismiss removes the failure, and nothing was captured"
else
  fail "dismissing a failed dictation"
  # End this fixture's dictation even when the assertion fails, before testing other sheets.
  press workspace ".sheet #capture-input" Escape >/dev/null
  quiet || { fail "voice fixture cleanup"; exit 1; }
fi
send 'call delete {"c":"prefs","id":"speech_by"}' 'call delete {"c":"prefs","id":"speech_languages"}'
fi

if part "An agent for one thought; what the host opens; links in a terminal; a session's details; a terminal open in 8 places"; then
# A per-task agent returns to the default for the next task.
new_task
js workspace "(document.querySelector('.sheet .cap-agent').click(), 1)" >/dev/null
until_has workspace "eval String(!!document.querySelector('.sheet .agent-list:popover-open'))" 3 "true" || fail "the agent control opens its list"
other="$(js workspace "document.querySelector('.sheet .agent-list [role=option][data-agent^=fixture-]:not([data-s=off])')?.dataset.agent ?? ''")"
if [ -n "$other" ]; then
  js workspace "(document.querySelector('.sheet .agent-list [data-agent=$other]').click(), 1)" >/dev/null
  home_says "Let the other agent have this one"
  until_has workspace "$(thought 'Let the other agent have this one' agent) + ' ' + __ws.records.prefs.get('agent').value + ' ' + __speech.cap.agent" 5 "$other fixture undefined" \
    && new_task && until_has workspace "eval document.querySelector('.sheet .cap-agent')?.dataset.agent" 5 "fixture" \
    && pass "a thought sent with an agent picked from the list is that agent's ($other); the default stays, and the control shows the default again for the next thought" || fail "an agent picked for one thought" "$(js workspace "JSON.stringify([__speech.cap.agent, __speech.cap.refused])")"
  js workspace "(async () => { const t = [...__ws.records.thoughts.values()].find(x => x.text === 'Let the other agent have this one'); if (t) { const tid = t.session_id && __ws.records.sessions.get(t.session_id)?.terminal_id; await __ws.call('thought.stop', { id: t.id }).catch(() => 0); if (tid) { await __ws.call('terminal.stop', { id: tid }).catch(() => 0); __ws.focusSession(tid); __ws.command('close-tab'); } await __ws.call('delete', { c: 'thoughts', id: t.id }).catch(() => 0); } return 1; })()" >/dev/null
else
  fail "an agent picked for one thought" "$(ask workspace "text .sheet .agent-list")"
fi
# An agent the core will not run a thought with: its sentence is under the field, and the words are back in it.
new_task
js workspace "(__speech.cap.agent = 'nobody', 1)" >/dev/null
home_says "Nobody can run this"
until_has workspace "text .sheet .capture [role=alert]" 5 "Align52 has no agent nobody" && [ "$(js workspace "$field.value + ' ' + __speech.cap.agent")" = "Nobody can run this nobody" ] \
  && pass "a thought the core refuses for its agent says why under the field, in the core's sentence, and its words and its agent are back" || fail "a refused agent" "$(ask workspace "text .sheet .capture [role=alert]" | cut -c1-200)"
js workspace "(__speech.cap.agent = undefined, __speech.cap.dest = undefined, 1)" >/dev/null
clear_field
js workspace "(__ws.show('$project'), 1)" >/dev/null

# The host's rule for opening, asked as a page asks: a web address, or what exists inside a folder the person opened.
real="$(cd "$tmp/project" && pwd -P)"
echo "not yours" > "$tmp/outside.txt" && ln -s "$tmp/outside.txt" "$tmp/project/way-out.txt"
host_open() { js workspace "__ws.call('host.open', $1)"; }
: > "$tmp/opened"
o1="$(host_open "{ target: '.gitignore', cwd: '$tmp/project' }")"
o2="$(host_open "{ target: 'https://example.com/docs?a=1' }")"
o3="$(host_open "{ target: '$tmp/project/.gitignore', reveal: true }")"
o4="$(host_open "{ target: '.', cwd: '$tmp/project' }")"
sleep 0.6
opened="$(sort "$tmp/opened" | tr '\n' '|')"
if [ "$o1|$o2|$o3|$o4" = "$real/.gitignore|https://example.com/docs?a=1|$real/.gitignore|$real" ] && [ "$opened" = "-R $real|-R $real/.gitignore|-t $real/.gitignore|-u https://example.com/docs?a=1|" ]; then
  pass "the host opens a web address in the browser and a file of text inside an opened folder in the text editor, and shows a file on request, and a folder, in Finder (to the check's own opener: nothing was opened here)"
else
  fail "what the host opens" "$o1|$o2|$o3|$o4 || $opened"
fi
refused=""
for no in "{ target: '/etc/hosts' }" "{ target: 'file:///etc/hosts' }" "{ target: '../outside.txt', cwd: '$tmp/project' }" "{ target: 'way-out.txt', cwd: '$tmp/project' }" "{ target: 'no-such-file.txt', cwd: '$tmp/project' }" \
  "{ target: 'x-apple.systempreferences://general' }" "{ target: 'https://' }" "{ target: '.gitignore' }"; do
  case "$(host_open "$no")" in error:*) ;; *) refused="$refused $no" ;; esac
done
sleep 0.3
count="$(wc -l < "$tmp/opened" | tr -d ' ')"
probe="$(host_open "{ target: '/etc/hosts', probe: true }")"
[ -z "$refused" ] && [ "$count" = 4 ] && [ "$probe" = None ] \
  && host_open "{ target: '../outside.txt', cwd: '$tmp/project' }" | grep -q "outside the folders you opened in Align52" \
  && pass "the host refuses, in a sentence, a path outside the opened folders (by name, through .., through a link that leads out), one that does not exist, one with no folder to start from, and any address that is not http or https; nothing was opened" \
  || fail "what the host refuses" "$refused | $count | $probe"

# In a real terminal: what it prints is found, a path only where the host says it exists inside the folder.
shell="$(js workspace "__ws.newTerminal('$project')")"
until_has workspace "eval __ws.records.terminals.get('$shell')?.state + ' ' + __ws.engines.get('$shell')?.attached" 10 "running true" || fail "a shell for the links"
sleep 1
term_line "echo see .gitignore:1 and https://example.com/docs, not /etc/hosts or missing.txt"
links="(async () => { const e = __ws.engines.get('$shell'), out = []; for (let y = 1; y <= e.term.buffer.active.length; y++) out.push(...(await e.links(y))); return out; })()"
found="$links.then((l) => (t => [t.includes('.gitignore:1'), t.includes('https://example.com/docs'), t.some((x) => x.includes('/etc/hosts') || x.includes('missing.txt'))].join(' '))(l.map((x) => x.text)))"
until_has workspace "eval $found" 8 "true true false" \
  && pass "a real terminal's links are the web address and the path that exists in its folder, with its line; a path outside the folder and one that does not exist are none" || fail "links in a real terminal" "$(js workspace "$links.then((l) => l.map((x) => x.text).join('|'))")"
: > "$tmp/opened"
js workspace "$links.then((l) => { const f = l.find((x) => x.text === '.gitignore:1'); f.activate({ metaKey: false, shiftKey: false }, f.text); f.activate({ metaKey: true, shiftKey: false }, f.text); f.activate({ metaKey: true, shiftKey: true }, f.text); return 1; })" >/dev/null
sleep 0.6
[ "$(sort "$tmp/opened" | tr '\n' '|')" = "-R $real/.gitignore|-t $real/.gitignore|" ] \
  && pass "a plain click on a link opens nothing; with ⌘ the host opens the file, and with ⇧⌘ shows it in Finder" || fail "a link followed" "$(tr '\n' '|' < "$tmp/opened")"

# A session's details: what it is, and its turns, from the records and the core's history.
sid="$(js workspace "[...__ws.records.sessions.values()].filter((s) => __ws.records.terminals.has(s.terminal_id ?? '')).sort((a, b) => b.turn - a.turn)[0]?.id ?? ''")"
if [ -n "$sid" ]; then
  js workspace "(__ws.focusSession('$sid'), __ws.command('session'), 1)" >/dev/null
  said="$(js workspace "(s => [...__ws.records.thoughts.values()].find(t => t.session_id === s.id)?.text ?? '')(__ws.records.sessions.get('$sid'))")"
  until_has workspace "eval String(__ws.ui.sheet?.kind === 'session' && document.querySelectorAll('.sheet .sx .line').length === 2 && document.querySelectorAll('.sheet .tn').length >= 1 && !!document.querySelector('.sheet .sh-f .key') && document.querySelectorAll('.sheet .sh-f .act').length >= 2)" 5 "true" \
    && ask workspace "text .sheet" | grep -q "Fixture agent" && { [ -z "$said" ] || ask workspace "text .sheet .sx" | grep -qF "$said"; } \
    && pass "⌘I shows a session's details in one sheet: its agent and state, its folder, what can be done, and each turn as the thought that began it ($(js workspace "document.querySelectorAll('.sheet .tn').length") of $(js workspace "__ws.records.sessions.get('$sid').turn") turns)" || fail "a session's details" "$(ask workspace "text .sheet" | tr '\n' '|' | cut -c1-300)"
  shot session-details workspace
  press workspace ".sheet" Escape >/dev/null
  until_has workspace "eval String(__ws.ui.sheet === null && !document.querySelector('.popup-layer:not([inert]) .sheet'))" 3 "true" \
    && pass "Escape closes session details" || fail "the session sheet closes" "$(js workspace "__ws.ui.sheet?.kind")"
else
  fail "a session's details" "no session with a terminal"
fi

# “The workspace”: park the page on Statistics while the host takes eight views.
# A visible terminal would reattach on a redraw and win one of those slots.
js workspace "(__ws.show('statistics'), 1)" >/dev/null
until_has workspace "eval String(!document.querySelector('.pane'))" 5 "true" || fail "the terminal page has left the workspace"
js workspace "(__ws.engines.get('$shell').detach(), 1)" >/dev/null
opened=$(grep -c '"name":"terminal.open","outcome":{"ok"' "$log")
for _ in 1 2 3 4 5 6 7 8; do send "call terminal.open {\"id\":\"$shell\",\"cols\":80,\"rows\":24,\"credit\":0}"; done
for _ in $(seq 1 50); do
  [ "$(grep -c '"name":"terminal.open","outcome":{"ok"' "$log")" -ge "$((opened + 8))" ] && break
  sleep 0.1
done
js workspace "(__ws.focusSession('$shell'), 1)" >/dev/null
until_has workspace "text .pane .strip[data-full]" 5 "is already open in the maximum number of panes." \
  && pass "a terminal that is open in 8 places says so, in the core's words, in the pane where a ninth view would open" || fail "a terminal open in 8 places" "$(js workspace "JSON.stringify([...__ws.ui.full])")"
shot terminal-full workspace
js workspace "(__ws.call('terminal.stop', { id: '$shell' }), 1)" >/dev/null
until_has workspace "eval __ws.records.terminals.get('$shell')?.state" 8 "exited" && js workspace "(__ws.focusSession('$shell'), __ws.command('close-tab'), 1)" >/dev/null
rm -f "$tmp/project/way-out.txt"
fi

if part "Previews beside a terminal: what a link opens, each kind, what a frame is held to, an agent's own, staying current"; then
fixture_project || { fail "the fixture folder opens"; exit 1; }
# A web server of the check's own on this machine, and a project with one file of each kind.
# It says its port once it has tried how this machine reaches it by another name: `localhost.` asks the resolver,
# which on a runner takes seconds. Its line is waited for, up to half a minute, not for a moment.
python3 "$host/scripts/frame-fixture.py" "$tmp/frames.log" "$host/scripts/frame-probe.html" > "$tmp/frames.port" &
for _ in $(seq 1 300); do [ -s "$tmp/frames.port" ] && break; sleep 0.1; done
read -r fport remote < "$tmp/frames.port"
[ -n "$fport" ] || fail "the check's own web server for frames said no port in half a minute"
real="$(cd "$tmp/project" && pwd -P)"
printf '# Smoke notes\n\nWritten by **the agent**. See [the log](plain.txt) and https://example.com/docs.\n\n<script>document.title = "ran"</script>\n\n- [x] one\n- [ ] two\n' > "$tmp/project/notes.md"
echo "plain words" > "$tmp/project/plain.txt"
echo "beside" > "$tmp/project/beside.txt"
python3 -c "
import zlib, struct, sys
w, h = 320, 200
raw = b''.join(b'\x00' + b''.join(bytes((40 + x * 200 // w, 60 + y * 150 // h, 190, 255)) for x in range(w)) for y in range(h))
chunk = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d))
open(sys.argv[1], 'wb').write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b''))
open(sys.argv[2], 'wb').write(b'%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n4 0 obj<</Length 44>>stream\nBT /F1 24 Tf 40 100 Td (Fixture PDF) Tj ET\nendstream endobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n')
open(sys.argv[3], 'w').write('a line of the log that goes on and on\n' * 70000)
open(sys.argv[4], 'wb').write(bytes(range(256)) * 8)
" "$tmp/project/shot.png" "$tmp/project/paper.pdf" "$tmp/project/big.log" "$tmp/project/data.bin"
echo '<!doctype html><title>Report</title><body style="font:16px system-ui;margin:24px"><h1>Report</h1><p>Written by the agent.</p><img src="shot.png" width="160">' > "$tmp/project/report.html"
js workspace "(__ws.show('$project'), 1)" >/dev/null
pshell="$(js workspace "__ws.newTerminal('$project')")"
until_has workspace "eval __ws.records.terminals.get('$pshell')?.state + ' ' + __ws.engines.get('$pshell')?.attached" 10 "running true" || fail "a shell for the previews"
sleep 1
term_line "echo notes.md plain.txt shot.png paper.pdf report.html big.log data.bin http://127.0.0.1:$fport/ https://example.com/docs"
plinks="(async () => { const e = __ws.engines.get('$pshell'), out = []; for (let y = 1; y <= e.term.buffer.active.length; y++) out.push(...(await e.links(y))); return out; })()"
# A link of the terminal, followed as a ⌘-click follows it; `$2`: with ⌥ or ⇧ as well.
click() { js workspace "$plinks.then((l) => { const f = l.find((x) => x.text === '$1'); f?.activate({ metaKey: true, shiftKey: '${2:-}' === 'shiftKey', altKey: '${2:-}' === 'altKey' }, f.text); return !!f; })" >/dev/null; }
shown() { echo "eval [...__ws.records.previews.values()].filter((p) => p.terminal_id === '$pshell').map((p) => p.title + ':' + p.kind + ':' + p.by).join(' ')"; }
# What the preview in front shows: its kind, and its words.
front="(p => p ? p.dataset.kind + ' ' + p.querySelector('.pv-b, .pv-f')?.tagName + ' ' + (p.querySelector('.pv-b')?.innerText ?? '').replace(/\\s+/g, ' ').slice(0, 300) : 'none')(document.querySelector('.pane:not([hidden]) > .pv'))"
until_has workspace "eval $plinks.then((l) => ['shot.png', 'data.bin', 'https://example.com/docs'].every((t) => l.some((x) => x.text === t)))" 8 "True" || fail "the links of the previews' terminal" "$(js workspace "$plinks.then((l) => l.map((x) => x.text).join('|'))")"
selected="$(js workspace "__ws.layout('$project').selected")"
panes_before=$(js workspace "__ws.L.panes(__ws.layout('$project')).length")
: > "$tmp/opened"
click notes.md
until_has workspace "$(shown)" 5 "notes.md:file:person" && until_has workspace "eval $front" 5 "markdown DIV Smoke notes" \
  && [ "$(js workspace "__ws.L.panes(__ws.layout('$project')).length - $panes_before")" = 1 ] \
  && [ "$(js workspace "String(__ws.layout('$project').selected === '$selected' && __ws.current().id === '$pshell')")" = true ] \
  && pass "⌘-click on a Markdown file's path shows it beside its terminal, in a pane of its own at the terminal's right, and the terminal keeps the keyboard" || fail "a Markdown preview" "$(js workspace "$front")"
[ "$(js workspace "(p => String(p.innerText.includes('<script>document.title = \"ran\"</script>') && !p.querySelector('script, iframe') && document.title !== 'ran' && !!p.querySelector('h1') && p.querySelectorAll('li').length === 2 && p.querySelectorAll('a').length === 2))(document.querySelector('.pv .md'))")" = true ] \
  && pass "Markdown is drawn by the page as text in its roles: a heading, a list, links; raw HTML in it is shown as the words it is and nothing of it runs" || fail "Markdown as text" "$(js workspace "document.querySelector('.pv .md')?.innerHTML.slice(0, 400)")"
shot preview-markdown workspace
click plain.txt
click notes.md altKey
click notes.md shiftKey
click https://example.com/docs
sleep 0.8
[ "$(sort "$tmp/opened" | tr '\n' '|')" = "-R $real/notes.md|-t $real/notes.md|-t $real/plain.txt|-u https://example.com/docs|" ] && [ "$(js workspace "__ws.records.previews.size")" = 1 ] \
  && pass "a file of text still goes to the editor and a web address that is not this machine's to the browser; ⌥⌘-click opens a previewed file in the editor instead, ⇧⌘-click shows it in Finder (to the check's own opener)" || fail "what still opens elsewhere" "$(tr '\n' '|' < "$tmp/opened")"
click plain.txt altKey
until_has workspace "eval $front" 5 "text DIV plain words" && pass "⌥⌘-click on a file of text shows it beside the terminal instead, as text" || fail "a text preview" "$(js workspace "$front")"
click big.log altKey
until_has workspace "eval $front.slice(0, 40) + ' ' + document.querySelector('.pv .pv-cut')?.innerText" 8 "The preview shows the beginning of" && [ "$(js workspace "String(document.querySelector('.pv pre').textContent.length <= 262144)")" = true ] \
  && pass "text longer than the page draws says that only its beginning is shown, and offers the editor" || fail "cut text" "$(js workspace "$front.slice(0, 80)")"
shot preview-cut workspace
click shot.png
until_has workspace "eval $front + ' ' + (i => i && i.naturalWidth + 'x' + i.naturalHeight + ' ' + (i.getBoundingClientRect().width <= i.parentElement.clientWidth))(document.querySelector('.pv-p img')) + ' ' + document.querySelector('.pv-n')?.textContent" 8 "320x200 true 320 × 200" \
  && js workspace "(document.querySelector('.pv-p img').click(), 1)" >/dev/null \
  && until_has workspace "eval String(document.querySelector('.pv-p.real img')?.getBoundingClientRect().width)" 3 "320" \
  && pass "a picture is shown fitted, with its size said, and at its real size on a click" || fail "a picture preview" "$(js workspace "$front")"
shot preview-picture workspace
click data.bin altKey
until_has workspace "eval $front" 5 "other DIV Align52 cannot preview data.bin" && pass "a file of a kind nothing shows says so, and offers Finder" || fail "a file of another kind" "$(js workspace "$front")"

# Frames: a page and a PDF from the host's own server, a local address as it is; each held to this machine.
frame="(f => f ? [f.getAttribute('sandbox'), new URL(f.src).host, f.src.split('/').pop()].join(' ') : 'no frame')(document.querySelector('.pane:not([hidden]) .pv iframe'))"
base="$(js workspace "__ws.call('host.frame', {}).then((f) => f.base)")"
fhost="$(echo "$base" | sed 's|http://||; s|/.*||')"
click report.html
until_has workspace "eval $frame" 8 "allow-scripts allow-forms allow-same-origin $fhost report.html" \
  && pass "a page is shown in a sandboxed frame that loads it from the host's own server, at an address that is not the app's" || fail "a page preview" "$(js workspace "$frame") | $base"
sleep 1
shot preview-page workspace
click paper.pdf
until_has workspace "eval $frame" 8 "$fhost paper.pdf" && [ "$(js workspace "String(document.querySelector('.pane:not([hidden]) .pv iframe').hasAttribute('sandbox'))")" = false ] \
  && pass "a PDF is shown by the web view's own viewer, in a frame from the host's server (the one frame with no sandbox: WebKit draws no PDF in one)" || fail "a PDF preview" "$(js workspace "$frame")"
sleep 1.5
shot preview-pdf workspace
click "http://127.0.0.1:$fport/"
until_has workspace "eval $frame" 8 "allow-scripts allow-forms allow-same-origin 127.0.0.1:$fport" && until_has workspace "$(shown)" 3 "127.0.0.1:$fport:web:person" \
  && grep -q "^127.0.0.1:$fport /\$" "$tmp/frames.log" \
  && pass "a web address of this machine is shown in a sandboxed frame, loaded as it is" || fail "a local address" "$(js workspace "$frame")"
sleep 1
shot preview-web workspace

# What a frame may not do, tried by a page that tries all of it: as a local address, and as a file of the project.
# (Room for them first: a terminal has eight previews beside it at most.)
for title in plain.txt big.log data.bin shot.png; do js workspace "(p => p && __ws.call('delete', { c: 'previews', id: p.id }))([...__ws.records.previews.values()].find((p) => p.title === '$title'))" >/dev/null; done
js workspace "(window.__probe = [], addEventListener('message', (e) => e.data?.probe && window.__probe.push(e.data.probe)), 1)" >/dev/null
echo "outside" > "$tmp/outside-frame.txt"
sed "s|<p id=\"said\">|<script>history.replaceState(null, '', '?remote=$remote\&inside=beside.txt\&outside=$base$tmp/outside-frame.txt\&local=http://127.0.0.1:$fport/self')</script><p id=\"said\">|" "$host/scripts/frame-probe.html" > "$tmp/project/probe.html"
follow() { js workspace "(__ws.follow('$pshell', { kind: '$1', target: '$2' }, '$tmp/project', {}), 1)" >/dev/null; }
follow web "http://127.0.0.1:$fport/probe.html?remote=$remote&local=http://localhost:$fport/self&outside=$base$tmp/outside-frame.txt"
until_has workspace "eval window.__probe.length" 15 "1" || fail "the probe as a local address answered"
follow path probe.html
until_has workspace "eval window.__probe.length" 15 "2" || fail "the probe as a file answered"
probes="$(js workspace "JSON.stringify(window.__probe)")"
api="window.__probe.every((p) => p.internals === 'undefined' && p.parent === 'refused' && p.records === 'refused' && p.protocol !== '200' && p.protocol !== 'loaded')"
[ "$remote" != none ] || fail "no address that reaches this machine is remote by the rule: what a frame may load cannot be told here"
[ "$(js workspace "String($api)")" = true ] && ! grep -q "REACHED" "$log" \
  && pass "a frame has nothing of the app: no bridge object, no way to the page around it or its records, and the host answers no command from it (tried through the web view's message handler and the app's own protocol)" || fail "a frame and the app's interface" "$probes"
[ "$(js workspace "String(window.__probe.every((p) => p.top === 'refused' && p.window === 'refused'))")" = true ] \
  && pass "a frame cannot move the window around it, and no window opens for it" || fail "a frame, the top window and new windows" "$probes"
[ "$(js workspace "String(window.__probe.every((p) => p.bars === '0 none none'))")" = true ] \
  && pass "a page in a frame shows no scrollbar: the host's style for frames reaches its scrollers, as a local address and as a file" || fail "scrollbars in a frame" "$probes"
[ "$(js workspace "String(window.__probe.every((p) => p.picture === 'refused' && p.request === 'refused'))")" = true ] && ! grep -q "/leak" "$tmp/frames.log" \
  && grep -q "\"stopped\":\"http://$remote/leak-frame\"" "$log" \
  && pass "a frame loads nothing from an address that is not this machine's: a picture, a request and a frame inside it were each refused, and none reached the server ($remote)" || fail "a frame and the network" "$probes | $(grep -c /leak "$tmp/frames.log")"
[ "$(js workspace "(p => String(!!p && p.inside === '200' && p.outside === '403' && p.local === 'refused'))(window.__probe.find((p) => 'inside' in p))")" = true ] \
  && [ "$(js workspace "(p => String(!!p && p.local === 'loaded' && p.outside !== '200' && p.outside !== 'loaded'))(window.__probe.find((p) => !('inside' in p)))")" = true ] \
  && pass "a page of the project reads the file beside it and no file outside the folders the person opened (the host's server answers 403), and nothing of another server; a local address reads nothing from the host's server" || fail "a frame and files" "$probes"
# Leaving for the web, by a link and by a redirect: stopped by the host, and offered to the person.
: > "$tmp/opened"
follow web "http://127.0.0.1:$fport/probe.html?remote=$remote&go=away"
until_has workspace "text .pv .strip" 15 "http://$remote/leak-away" && grep -q "\"stopped\":\"http://$remote/leak-away\"" "$log" \
  && js workspace "(document.querySelector('.pv .strip .btn').click(), 1)" >/dev/null && sleep 0.6 \
  && [ "$(cat "$tmp/opened")" = "-u http://$remote/leak-away" ] && ! grep -q "/leak" "$tmp/frames.log" \
  && pass "a frame that tries to go to an address that is not this machine's is stopped by the host; the page says where it wanted to go and the person may open that in the browser" || fail "a frame leaving for the web" "$(ask workspace "text .pv .strip") | $(cat "$tmp/opened")"
shot preview-stopped workspace
# The page reports its completed checks before navigating. Wait for that report as well as the host’s redirect decision.
probes_before="$(js workspace "window.__probe.length")"
follow web "http://127.0.0.1:$fport/probe.html?remote=$remote&go=redirect"
until_has workspace "eval String(window.__probe.length > $probes_before)" 40 "true" || fail "the redirecting preview completed its checks" "$(ask workspace "text .pv")"
for _ in $(seq 1 60); do grep -q "\"stopped\":\"http://$remote/leak-redirect\"" "$log" && break; sleep 0.2; done
grep -q "\"stopped\":\"http://$remote/leak-redirect\"" "$log" && ! grep -q "/leak" "$tmp/frames.log" \
  && pass "a local address that redirects to one that is not is stopped at the redirect" || fail "a redirect out of this machine"
js workspace "(document.querySelector('.pv .strip .btn:last-child')?.click(), 1)" >/dev/null

# An agent shows what it made with the core's own tool, run in its terminal with that terminal's token; it takes
# nothing from the person. (The fixture agent has no step that runs a program, so the check types what an agent runs.)
aterm="$(js workspace "__ws.newTerminal('$project')")"
until_has workspace "eval __ws.records.terminals.get('$aterm')?.state + ' ' + __ws.engines.get('$aterm')?.attached" 10 "running true" || fail "a shell for the agent's preview"
sleep 1
echo "# Made by the agent" > "$tmp/project/made.md"
selected="$(js workspace "__ws.layout('$project').selected")"
term_line "align52 preview made.md"
ashown="eval [...__ws.records.previews.values()].filter((p) => p.terminal_id === '$aterm').map((p) => p.title + ':' + p.kind + ':' + p.by).join(' ')"
until_has workspace "$ashown" 8 "made.md:file:agent" \
  && until_has workspace "eval String(!!document.querySelector('.tab .st.by[data-by=agent]')) + ' ' + [...document.querySelectorAll('.pv .pv-by')].map((b) => b.textContent).join()" 5 "true Opened from its terminal" \
  && [ "$(js workspace "String(__ws.layout('$project').selected === '$selected' && __ws.current().id === '$aterm')")" = true ] \
  && pass "align52 preview, run in a terminal as an agent runs it, shows the file beside that terminal, marked on its tab and in its head as opened by the agent, and the terminal keeps the selection" || fail "a preview an agent opens" "$(ask workspace "$ashown") | $(ask workspace "$(screen)" | tail -3 | tr '\n' '|')"
shot preview-agent workspace
term_line "align52 preview /etc/hosts; align52 preview https://example.com/"
until_has workspace "eval __ws.text().replace(/\n/g, '')" 8 "outside the folders you opened in Align52" && until_has workspace "eval __ws.text().replace(/\n/g, '')" 3 "this one opens in the browser" \
  && pass "what the core will not show for an agent is said in the agent's terminal, in the core's words" || fail "the tool's refusals"

# Staying current with no timer: after its terminal has printed and gone quiet, and on Reload.
js workspace "(__ws.focusSession('$pshell'), 1)" >/dev/null
click notes.md
until_has workspace "eval $front" 5 "markdown DIV Smoke notes" || fail "the notes are in front again"
echo "A line added later." >> "$tmp/project/notes.md"
term_line "echo wrote the notes"
until_has workspace "eval $front" 6 "A line added later." && pass "a preview follows its file once its terminal has printed something and gone quiet" || fail "a preview follows its file" "$(js workspace "$front")"
echo "And one more." >> "$tmp/project/notes.md"
sleep 1.5
[ "$(js workspace "String(document.querySelector('.pv .md').innerText.includes('And one more.'))")" = false ] && js workspace "(__ws.command('reload-preview'), 1)" >/dev/null \
  && until_has workspace "eval $front" 5 "And one more." && pass "nothing watches the file while nothing happens; Reload (⌘R) reads it anew" || fail "Reload"
mv "$tmp/project/notes.md" "$tmp/notes.away" && js workspace "(__ws.command('reload-preview'), 1)" >/dev/null
until_has workspace "eval $front" 5 "said DIV notes.md is no longer available" && ask workspace "text .pv .pv-s" | grep -q "notes.md does not exist" \
  && mv "$tmp/notes.away" "$tmp/project/notes.md" && js workspace "(__ws.command('reload-preview'), 1)" >/dev/null && until_has workspace "eval $front" 5 "markdown DIV Smoke notes" \
  && pass "a file that went away is said so in the core's sentence, and is shown again once it is back" || fail "a file that went away" "$(js workspace "$front")"
# A local address nothing listens at yet: said, and shown once its server answers and the terminal has gone quiet.
for _ in 1 2 3 4; do js workspace "(p => p && __ws.call('delete', { c: 'previews', id: p.id }))([...__ws.records.previews.values()].find((p) => p.target.includes('probe.html')))" >/dev/null; done
quietport="$(python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')"
follow web "http://127.0.0.1:$quietport/"
until_has workspace "eval $front" 8 "web DIV No server is responding at" || fail "nothing listening is said" "$(js workspace "$front")"
shot preview-nothing workspace
python3 -m http.server "$quietport" --bind 127.0.0.1 --directory "$tmp/project" >/dev/null 2>&1 &
late=$!
# The terminal speaks once the server answers, which a busy machine's Python takes its time to start.
for _ in $(seq 1 100); do curl -s -o /dev/null "http://127.0.0.1:$quietport/" && break; sleep 0.1; done
term_line "echo the server is up"
until_has workspace "eval $frame" 8 "allow-scripts allow-forms allow-same-origin 127.0.0.1:$quietport" && pass "a local address that nothing answers says so, and is shown once its server does and its terminal has gone quiet" || fail "a server that starts later" "$(js workspace "$front")"
kill "$late" 2>/dev/null

# The keys: from the terminal to its preview and back, and ⌘W on a preview closes it for good.
js workspace "(__ws.focusSession('$pshell'), __ws.command('preview'), 1)" >/dev/null
until_has workspace "eval String(!!__ws.current().preview && !__ws.current().id)" 3 "true" && js workspace "(__ws.command('preview'), 1)" >/dev/null \
  && until_has workspace "eval String(__ws.current().id)" 3 "$pshell" \
  && pass "⌘P moves between a terminal and the preview beside it" || fail "the key between a terminal and its preview"
count=$(js workspace "__ws.records.previews.size")
js workspace "(__ws.command('preview'), __ws.command('close-tab'), 1)" >/dev/null
until_has workspace "eval __ws.records.previews.size" 5 "$((count - 1))" && pass "⌘W on a preview closes it: its record is gone" || fail "closing a preview"
# The ninth beside one terminal: the core's sentence, under the terminal.
for n in 1 2 3 4 5 6 7 8 9; do echo "# Note $n" > "$tmp/project/n$n.md"; done
for _ in $(seq 1 12); do
  [ "$(js workspace "[...__ws.records.previews.values()].filter((p) => p.terminal_id === '$pshell').length")" -le 0 ] && break
  js workspace "(p => p && __ws.call('delete', { c: 'previews', id: p.id }))([...__ws.records.previews.values()].find((p) => p.terminal_id === '$pshell'))" >/dev/null
done
for n in 1 2 3 4 5 6 7 8; do js workspace "__ws.call('preview.open', { terminal: '$pshell', target: '$tmp/project/n$n.md' })" >/dev/null; done
js workspace "(__ws.focusSession('$pshell'), 1)" >/dev/null
follow path n9.md
until_has workspace "text .pane .strip[data-refused]" 5 "Align52 could not preview n9.md" && [ "$(js workspace "[...__ws.records.previews.values()].filter((p) => p.terminal_id === '$pshell').length")" = 8 ] \
  && pass "a ninth preview beside one terminal is refused in the core's words, under that terminal: $(ask workspace "text .pane .strip[data-refused] .said")" || fail "the ninth preview" "$(ask workspace "text .pane .strip")"
shot preview-ninth workspace
js workspace "(document.querySelector('.strip[data-refused] .btn:last-child').click(), 1)" >/dev/null
previews=$(js workspace "__ws.records.previews.size")
# The top frame: sent anywhere but to the app's own pages, the host brings it back.
js workspace "(setTimeout(() => (location.href = 'http://127.0.0.1:$fport/'), 50), 1)" >/dev/null
for _ in $(seq 1 50); do grep -q "\"top\":\"http://127.0.0.1:$fport/\"" "$log" && break; sleep 0.2; done
until_has workspace "eval __ws.ui.ready + ' ' + location.protocol" 15 "true tauri:" && grep -q "\"top\":\"http://127.0.0.1:$fport/\"" "$log" \
  && pass "a top frame sent to an address that is not the app's own page is brought back to it by the host" || fail "the top frame stays on the app's pages" "$(js workspace "location.href")"
js workspace "(__ws.menu.dry = true)" >/dev/null
js workspace "(__ws.show('$project'), 1)" >/dev/null
until_has workspace "eval __ws.records.previews.size + ' ' + document.querySelectorAll('.pane:not([hidden]) > .pv').length" 8 "$previews 1" \
  && pass "the previews are back after the page starts again, beside their terminal" || fail "previews after the page restarts"
js workspace "(__ws.show('$project'), 1)" >/dev/null
terminals=$(ask workspace "eval __ws.records.terminals.size")

# Closing the window leaves the status menu; showing it again comes back to the same workspace.
panes=$(ask workspace "eval __ws.L.panes(__ws.layout('$project')).length")
send "close workspace"
sleep 1
[ "$(hstate 'len(d["windows"])')" = 0 ] || fail "the workspace window closes"
send "show"
until_has workspace "eval __ws.ui.ready" 10 "True" && js workspace "(__ws.show('$project'), 1)" >/dev/null \
  && until_has workspace "eval document.querySelectorAll('.pane:not([hidden])').length" 5 "$panes" \
  && pass "closing the workspace window leaves the status menu; it comes back with its workspace" || fail "close and show the window"
layout=$(ask workspace "eval JSON.stringify(__ws.layout('$project'))")
panes=$(ask workspace "eval __ws.L.panes(__ws.layout('$project')).length")
running=$(ask workspace "eval [...__ws.records.terminals.values()].filter(t=>t.state==='running').length")
sleep 1
# A workspace in a window of its own: out of the main window with its panes, back when that window closes, and out again
# for the relaunch below. The window has a label of its own, so the page in it is asked as `ws-<project>`.
# What a terminal of the workspace shows, to be found again where the workspace goes: the first line of its screen, in base64 (it
# may hold any character), asked of whichever page shows it.
cur="$(js workspace "[...__ws.engines].find(([id, e]) => e.element.isConnected && !e.element.hidden && __ws.records.terminals.get(id)?.project_id === '$project')?.[0] ?? ''")"
# (A terminal is as wide as the pane of the window that shows it, and wraps its lines there: the words are compared with
# their spaces and line ends left out, a wrapped line joined to the one it continues.)
words="(id => { const b = __ws.engines.get(id)?.term.buffer.active; if (!b) return null; let out = ''; for (let i = 0; i < b.length; i++) out += (b.getLine(i)?.isWrapped ? '' : ' ') + b.getLine(i)?.translateToString(true); return out.replace(/\\s+/g, ''); })"
want="$(js workspace "btoa(unescape(encodeURIComponent(($words('$cur')?.slice(0, 40)) ?? '')))")"
screen_has() { echo "eval String((w => ($words('$cur') ?? '').includes(decodeURIComponent(escape(atob(w)))))('$want'))"; }
[ -n "$cur" ] && [ -n "$want" ] || fail "a terminal shown in the workspace has words on its screen" "terminal '$cur', its first line '$want'"
js workspace "(__ws.call('host.window', { do: 'pop', project: '$project', w: 900, h: 600 }), 1)" >/dev/null
until_has workspace "eval JSON.stringify([...__ws.ui.out])" 15 "$project" \
  && until_has "ws-$project" "eval __ws.ui.only + ' ' + document.querySelectorAll('.side').length + ' ' + document.querySelectorAll('.pane:not([hidden])').length" 10 "$project 0 $panes" \
  && [ "$(hstate "'ws-$project' in d['windows']")" = True ] \
  && pass "a workspace taken out has a window of its own, with no sidebar and its panes, and the main window lets go of it" || fail "a workspace in a window of its own" "$(js workspace "JSON.stringify([...__ws.ui.out])")"
[ "$(js workspace "__ws.ui.view")" != "$project" ] && until_has "ws-$project" "$(screen_has)" 10 "true" \
  && pass "the workspace has left the main window, which shows another view, and its window shows the terminal's screen as it was" || fail "the workspace shows in its window" "main shows $(js workspace "__ws.ui.view"); the window: $(js "ws-$project" "__ws.text('$cur')" | head -c 200)"
send "close ws-$project"
until_has workspace "eval JSON.stringify([...__ws.ui.out]) + ' ' + __ws.ui.view" 10 "[] $project" \
  && pass "closing a workspace's window puts the workspace back into the main window, in view" || fail "closing a workspace's window"
until_has workspace "$(screen_has)" 10 "true" && until_has workspace "eval document.querySelectorAll('.pane:not([hidden])').length" 5 "$panes" \
  && until_has workspace "eval (e => String(e.attached && e.term.cols === __ws.records.terminals.get('$cur').cols && e.term.rows === __ws.records.terminals.get('$cur').rows))(__ws.engines.get('$cur'))" 10 "true" \
  && pass "back in the main window the workspace shows its panes and the terminal's screen as it was, its terminal open again and the size its process has" || fail "the workspace's terminal after its window closed" "$(js workspace "(e => [e.attached, e.term.cols + 'x' + e.term.rows, e.fit.proposeDimensions()?.cols, JSON.stringify(__ws.records.terminals.get('$cur')?.cols), document.querySelectorAll('.pane:not([hidden])').length].join(' '))(__ws.engines.get('$cur'))") $(js workspace "__ws.text('$cur')" | head -c 200)"
js workspace "(__ws.call('host.window', { do: 'pop', project: '$project', w: 900, h: 600 }), 1)" >/dev/null
until_has workspace "eval JSON.stringify([...__ws.ui.out])" 15 "$project" || fail "the workspace is out again before the quit"
quit && pass "the app quits on request" || fail "the app quits on request"
fi

if part "Relaunched"; then
launch
until_has workspace "eval __ws.ui.ready" 10 "True" || fail "the relaunched page reaches the core"
until_has workspace "eval JSON.stringify([...__ws.ui.out])" 20 "$project" && until_has "ws-$project" "eval __ws.ui.only" 10 "$project" \
  && pass "a workspace that was out at the quit is out again in its window after the relaunch" || fail "a workspace's window comes back after a relaunch"
send "close ws-$project"
until_has workspace "eval JSON.stringify([...__ws.ui.out])" 10 "[]" || fail "the restored window closes"
js workspace "(__ws.menu.dry = true)" >/dev/null
js workspace "(__ws.show('$project'), 1)" >/dev/null
[ "$(ask workspace "eval JSON.stringify(__ws.layout('$project'))")" = "$layout" ] \
  && pass "after quit and relaunch the workspace's layout is restored as it was" || fail "the layout is restored"
until_has workspace "eval document.querySelectorAll('.pane:not([hidden])').length" 5 "$panes" || fail "its panes are shown"
[ "$(ask workspace "eval __ws.records.terminals.size")" = "$terminals" ] \
  && [ "$(ask workspace "eval [...__ws.records.terminals.values()].filter(t=>t.state==='running').length")" = "$running" ] \
  && pass "nothing is started again: the same terminals, still running" || fail "nothing reruns"
until_has workspace "eval __ws.records.previews.size + ' ' + document.querySelectorAll('.pane:not([hidden]) > .pv').length" 5 "$previews 1" \
  && pass "the previews outlive the app and its core: after quit and relaunch they are beside their terminal again" || fail "previews after a relaunch" "$(js workspace "__ws.records.previews.size")"
until_has workspace "eval [...document.querySelectorAll('.tab .lbl')].map(s=>s.textContent).join('|')" 5 "Hello from the smoke" \
  && pass "the run's tab is back with its name" || fail "the run's tab"
shot relaunched workspace
until_has workspace "eval document.querySelector('.srow[data-id=\"$loose\"]')?.closest('.ws')?.querySelector('.name .lbl')?.textContent" 5 "Scratch" && pass "a sign-in terminal still running is listed again" || fail "the sign-in terminal is listed again"
js workspace "__ws.focusSession('$pshell')" >/dev/null
term_line "echo restored-\$((11*7))"
until_has workspace "eval __ws.text('$pshell')" 10 "restored-77" && pass "the restored terminal accepts new input" || fail "typing after relaunch"
term_line "sleep 600"
until_has workspace "eval __ws.call('terminal.runs', {id:'$pshell'}).then(r => r.what.join(' '))" 5 "sleep 600" || fail "the job in the project to close"
# The workspace's own menu is the system's; the check runs its item as choosing it would.
js workspace "(document.querySelector('[data-workspace=\"$project\"] .row.w').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true})), 1)" >/dev/null
js workspace "__ws.choose('Close project')" >/dev/null
until_has workspace "text .ending-row" 5 "sleep 600" && pass "the project countdown names its running job" || fail "close countdown"
ask workspace "click .ending-row .danger" >/dev/null
until_has workspace "eval String(__ws.records.projects.get('$project').open) + ' ' + [...__ws.records.terminals.values()].filter(t=>t.project_id==='$project'&&t.state==='running').length" 10 "false 0" \
  && pass "it closes the workspace and stops its sessions" || fail "close workspace"
js workspace "(__ws.command('open-workspace'), 1)" >/dev/null
until_has workspace "eval String(__ws.records.projects.get('$project').open) + ' ' + String(!document.querySelector('.sheet[role=dialog]'))" 5 "true true" \
  && pass "the direct folder picker reopens the closed project" || fail "reopen with the direct picker"
until_has workspace "eval __ws.ui.view" 5 "$project" && [ "$(ask workspace "eval JSON.stringify(__ws.layout('$project').tree)")" != null ] \
  && [ "$(ask workspace "eval __ws.records.terminals.size")" = "$terminals" ] \
  && pass "reopening it restores its layout and history and starts nothing" || fail "reopen a workspace"
quit && pass "the app quits on request again" || fail "the second quit"
fi

section ""
echo "== Where the time went ($SECONDS s in all)"
printf '%s' "$timings" | sort -rn | sed 's/^/   /'
echo
[ "$fails" = 0 ] && echo "PASS  smoke" || echo "FAIL  smoke: $fails failed"
exit "$fails"
