# Can a throwaway sandbox simply have the person's agents, set up and signed in, with nothing asked?

Proof of concept, 2026-12-14, Docker Desktop (engine 29.10.1, linux/amd64) on Windows 11. Made-up keys and
tokens only; no sign-in was completed; nothing outside this folder was written.

## Verdict

**Yes for Claude Code, Codex and OpenCode, with one honest exception: the trust question for the project folder.**
One read-only volume, filled once with the makers' installers, gives every sandbox the agents in under a second,
with no install, no update and no first-run questions, provided the app writes a few small files into the memory
home at start and passes a credential in the environment. The folder-trust question is the only thing that
remains, and it should remain a decision of the person (see "Trust").

Not proven with a real account: every key and token here was made up, so "signed in" means "the interface starts
at the prompt and the status command says signed in"; the first real request was never sent.

## The recipe that worked

### Fill once (helper container, ordinary Debian 12 + curl, `HOME=/agents` on the volume)

    docker volume create agents
    docker run --rm -v agents:/agents -e HOME=/agents <debian+curl> bash -c '
      curl -fsSL https://claude.ai/install.sh | bash
      curl -fsSL https://chatgpt.com/codex/install.sh | sh
      curl -fsSL https://opencode.ai/v2/install | bash
      chmod -R a+rX /agents'

Codex only: start its interface once in the helper with a made-up key so that it unpacks its second package
(`/agents/.codex/packages/app-server-daemon`, 475 MB), then delete the helper's `auth.json`. Otherwise every
signed-in sandbox unpacks those 486 MB into its memory home.

### Every sandbox (the app's present flags unchanged, plus)

Mount: `-v agents:/agents:ro` (same path as at install: needed for Codex, see below).

Links made by the start script in the memory home (the start script already links `.local/bin` and
`.opencode/bin` from the image's home; the same idea, pointed at the volume):

    mkdir -p ~/.local/bin ~/.codex
    ln -s /agents/.local/share/claude/versions/<version>  ~/.local/bin/claude
    ln -s /agents/.codex/packages/standalone/current/bin/codex  ~/.local/bin/codex
    ln -s /agents/.codex/packages  ~/.codex/packages
    mkdir ~/.opencode && ln -s /agents/.opencode/bin ~/.opencode/bin

Variables and files:

| Agent | Self-update off | Signed in without a browser | First-run questions gone |
|---|---|---|---|
| Claude Code | `DISABLE_AUTOUPDATER=1` (documented; `DISABLE_UPDATES=1` also blocks the manual `claude update`) | `CLAUDE_CODE_OAUTH_TOKEN` (documented, from `claude setup-token`), or the proxy way: `ANTHROPIC_BASE_URL` + `ANTHROPIC_AUTH_TOKEN=<placeholder>` | `~/.claude.json` containing `{"hasCompletedOnboarding":true}` (observed, not documented) |
| Codex | `check_for_update_on_startup = false` in `~/.codex/config.toml` (documented) | `printenv KEY \| codex login --with-api-key` at start (documented; writes `~/.codex/auth.json` in the memory home), or the proxy way: a `[model_providers.x]` block with `base_url` and `env_key` plus `model_provider = "x"` (documented) | nothing more needed |
| OpenCode | `autoupdate` / `update` setting (documented; not exercised, see below) | provider variable such as `ANTHROPIC_API_KEY` (documented) | asks nothing at all |

With exactly this, in a fresh memory home:

- Claude Code + made-up `CLAUDE_CODE_OAUTH_TOKEN` + `hasCompletedOnboarding`: the first and only screen is the
  folder-trust question. With the trust entry as well: straight at the prompt (a one-line notice that the made-up
  token got a 401 from the maker's server, as expected).
- Claude Code + `ANTHROPIC_BASE_URL` + `ANTHROPIC_AUTH_TOKEN` placeholder: same, and no 401 notice.
- Codex after `login --with-api-key`, or with the proxy provider block: straight at the prompt, `codex login status`
  exit 0 ("API key configured"); with the provider block the status command still says "Not logged in" (exit 1) but
  the interface goes straight to the prompt.
- OpenCode: straight at the prompt in every case; `opencode auth list` shows `Anthropic ANTHROPIC_API_KEY environment`
  and the Claude models appear in its model list.

### Trust

Claude Code's "Is this a project you created or one you trust?" is controlled by
`projects["<absolute folder>"].hasTrustDialogAccepted` in `~/.claude.json` (documented on the permissions page;
there is no setting, variable or flag for it; `claude -p` does not show it). In a sandbox the folder is always
`/work` and the home is thrown away, so without a seed the person is asked **in every sandbox**; the default
answer is "No, exit". The app can write `"projects":{"/work":{"hasTrustDialogAccepted":true}}` into the fresh
`~/.claude.json`, and then nothing is asked. That is a decision made on the person's behalf. The owner settled it on
14 December 2026: a sandbox is the app's own making, so the app answers the question in every sandbox and spares the
person the click. It then covers what the project folder itself configures for the agent (hooks, servers), which run
inside the sandbox without the question. `IS_DEMO=1` (documented as a demo switch) skips the onboarding too but not the trust question.

Codex asked no trust question for `/work` in this layout (a folder whose `.git` is masked); its control is
`[projects."<path>"] trust_level = "trusted"` in `config.toml` (documented). OpenCode has no such question.

## Question 1: one install, many sandboxes

Reproduced flags: `--pull=never --log-driver=none --rm --cap-drop=ALL --security-opt=no-new-privileges:true
--read-only --memory/--memory-swap --cpus --pids-limit=4096`, the three `--tmpfs` mounts with the same options,
`--user` for images with a regular user, `HOME=/var/tmp/align52-home` (and `CARGO_HOME`, `GOPATH`), the two
`ALIGN52_SANDBOX*` variables, the project at `/work`, a read-only mask on `/work/.git`, `--entrypoint sh` with the
same `mkdir` lines. **Not reproduced:** the provider-only network and its proxy variables (containers had the
default bridge network), the labels, `-d` with the keep-alive loop (containers ran one script in the foreground),
the remote core and its links. Memory 6 GiB and 4 CPUs were fixed values, not computed from the machine.

| Sandbox image | user | Claude Code | Codex | OpenCode |
|---|---|---|---|---|
| debian:bookworm-slim | root (no capabilities) | ok | ok | ok |
| debian:bookworm-slim | 1234:1234 (no passwd entry) | ok | ok | ok |
| ubuntu:24.04 | 1000:1000 | ok | ok | ok |
| node:22-bookworm | 1000:1000 | ok | ok | ok |
| python:3.12-slim | root | ok | ok | ok |
| alpine:3.21 | root | **needs its own musl volume** (glibc binary: "No such file or directory", exit 127); with a volume filled in an Alpine helper: ok | ok (one static binary serves both) | glibc binary does not run (exit 127); a musl fill was not tried here |

"ok" = `--version`, the sign-in status command and a 15 s start of the interface under a pty all worked.

- **Paths.** Claude Code is one file, `…/.local/share/claude/versions/<version>`; `…/.local/bin/claude` on the
  volume is an absolute link to it. Link or `PATH` the file itself and the volume can be mounted anywhere (tested at
  `/opt/a52/agents`). Codex and OpenCode also ran from another path, but Codex's `packages/*/current` links are
  absolute, so the `~/.codex/packages` trick needs the install path.
- **User id.** Makes no difference once the volume is world-readable (`chmod -R a+rX`); root in the sandbox has no
  capabilities, so files readable only by their owner would fail.
- **When it cannot write next to itself.**
  - Claude Code, same version as the newest: no message, no delay, exit codes normal. `claude update` says "up to
    date" but **copies the whole binary (305 MB) into the memory home** and repoints `~/.local/bin/claude` at the copy.
  - Claude Code, older version (2.1.340) left running: within 150 s it **silently downloaded 2.1.346 (305 MB) into
    the memory home**, repointed `~/.local/bin/claude`, showed "Update installed · Restart to update"; the next
    start ran the new version from memory. Every sandbox would repeat that. With `DISABLE_AUTOUPDATER=1`: nothing
    downloaded, no message, the binary link untouched; the home held 23 MB after 150 s (1.6 MB after a 12 s start;
    what the other 21 MB are was not looked into).
    `DISABLE_UPDATES=1`: `claude update` answers "Updates are disabled by your administrator" and exits 0.
  - Codex: signed in, unpacks `app-server-daemon` (486 MB) into `~/.codex/packages`; with the link to the pre-filled
    volume the home stays at 1.3 MB. One start-up warning: "could not find bubblewrap on PATH … will use the bundled
    bubblewrap".
  - OpenCode: writes about 1.3 MB (database, logs) into the home, nothing else. It was the newest version, so its
    self-update against a read-only binary was not observed.

## Question 2: what a fresh home asks

| Agent | Fresh home, no credential | With credential in the environment |
|---|---|---|
| Claude Code | 1 theme, 2 sign-in method, 3 browser sign-in | `CLAUDE_CODE_OAUTH_TOKEN`: **still** theme, then sign-in method (the token alone does not skip onboarding). `ANTHROPIC_API_KEY`: theme, then "Do you want to use this API key?" (default **No**), then sign-in method. `ANTHROPIC_AUTH_TOKEN` + base URL: theme, security notes, folder trust, prompt |
| Codex | sign-in method (ChatGPT / device code / other) | variables alone (`OPENAI_API_KEY`, `CODEX_API_KEY`) do **not** help the interface: same sign-in screen. After `codex login --with-api-key`: prompt |
| OpenCode | nothing; starts at the prompt with a free model | nothing |

Smallest thing that removes Claude Code's questions without copying a sign-in file: one line in `~/.claude.json`,
`{"hasCompletedOnboarding":true}`. **Observed only**: the maker's pages speak of "a record that you completed
setup" in that file but do not name the key. A `theme` in `settings.json` (documented) preselects the theme but
does not skip the screen. For `ANTHROPIC_API_KEY` the approval question is skipped only by
`customApiKeyResponses.approved` holding the key's last 20 characters (observed, not documented); the documented
ways around it are `ANTHROPIC_AUTH_TOKEN` or an `apiKeyHelper` setting, both of which went straight to the prompt.
No telemetry or terms question appeared in any agent.

## Question 3: the person's set-up in a sandbox (Claude Code, all made up)

Made-up set-up: instructions file, two skills, a subagent, a command, two plugins installed from a local made-up
marketplace, one MCP server without a key; 15 files, 152 kB.

| Way | Starts | Skills, command, instructions | Plugins | MCP server | When the agent wants to write |
|---|---|---|---|---|---|
| (a) copy into the memory home at start | yes | yes | yes | yes | everything works (plugin uninstall, marketplace update, `mcp add`) and is thrown away with the sandbox. 4–21 ms, 60 kB |
| (b) read-only mounts onto `~/.claude/skills`, `commands`, `agents`, `plugins`, `CLAUDE.md` | **as the app is today: no** | | | | Docker creates the home before the start script: `mkdir: cannot create directory … File exists`, the container ends. With a non-root user the home then belongs to root: `Permission denied` |
| (b) same, start script tolerant, root user | yes | yes | **installed but disabled** (the switch is in `settings.json`, which is not among the folders) | no (it lives in `~/.claude.json`) | `EROFS: read-only file system` and exit 1 for plugin uninstall and marketplace update |
| (b') read-only volume elsewhere, links from the home, `settings.json` copied | yes (root and uid 1000) | yes | yes | no, unless `~/.claude.json` is written | same `EROFS` errors, exit 1 |
| (c) `CLAUDE_CONFIG_DIR` at a read-only prepared folder | yes | yes | yes | yes | every write fails: "MCP server … was not saved", plugin commands exit 1, and in the interface "Transcript writes are failing (read-only filesystem — EROFS) · recent messages may not be saved for resume" |
| (d) `CLAUDE_CODE_PLUGIN_SEED_DIR` (documented, read-only by design) + links for the rest + `settings.json` | yes | yes | yes in the interface | no, unless written | no errors; plugin commands succeed in the home |

**Least fragile: (a), a copy at start.** It is the only way in which nothing the agent does fails, it costs
milliseconds, and the person's files cannot be changed from inside the sandbox. If plugin caches grow large, (d)
keeps them out of memory with the maker's own mechanism. Two things to know for any way:
`installed_plugins.json` records the absolute install path (the set-up must be prepared for the sandbox's home
path, here `/var/tmp/align52-home`), and a marketplace given as a folder is read in place (it must exist at the
same path in the sandbox). The subagent file was in place in every way; that it loads was not separately confirmed
(the `/agents` screen no longer lists them).

## Question 4: signed in without signing in

Covered in the recipe. In short: Claude Code with `CLAUDE_CODE_OAUTH_TOKEN` in a fresh home still shows the theme
and sign-in screens; with the one-line `~/.claude.json` it shows only the trust question; `claude auth status`
reports signed in either way. The proxy way needs `ANTHROPIC_AUTH_TOKEN` (not `ANTHROPIC_API_KEY`) to avoid the
key-approval question. Codex needs the `login --with-api-key` step or a provider block, not just a variable.
OpenCode needs only the variable.

## Numbers

| | |
|---|---|
| Fill, Claude Code | 24 s (glibc), 22 s (musl); 292 MB / 287 MB |
| Fill, Codex | 17 s; 475 MB, plus 25 s and 475 MB for the daemon package |
| Fill, OpenCode | 11 s; 261 MB |
| Sandbox start to `claude --version`, with the volume | 0.85–1.4 s, against 0.75–1.1 s for the same sandbox doing nothing: the mount and links cost about 0.1 s |
| Same by installing inside the sandbox | 22 s and 292 MB of memory for Claude Code alone (already known) |
| `claude --version` / `auth status` / first screen | 5 ms / 0.1 s / 0.15–0.6 s |
| Memory home after one Claude Code start | 1.6 MB after 12 s (a changelog cache); 23 MB after 150 s or after plugin commands |
| Copying the made-up set-up | 4–21 ms, 60 kB |

## Antigravity and Pi (brief)

- **Antigravity** (`agy` 1.5.30, one 345 MB file in `.local/bin`, filled in 10 s): runs read-only from the volume on
  the glibc images as root and as uid 1000; not on Alpine with the glibc fill (exit 127). A fresh home shows one
  question: "Select login method: Continue with Google / Use enterprise SSO". The maker documents `GEMINI_API_KEY`
  with `modelProvider: gemini` in `~/.gemini/antigravity-cli/settings.json`, and `agy login --no-browser`; neither
  was tried. No documented update-off setting was found. Writes about 1.2 MB into the home.
- **Pi** (1.10.0, 399 MB with its own Node, 281 s to fill because the installer asks two questions on a terminal):
  the `pi` launcher is a script that needs `node` on `PATH`, so two folders must be on `PATH`
  (`…/.pi/agent/bin` and `…/.local/share/pi-node/node-v22.24.0-linux-x64/bin`). With that it runs read-only from
  the volume on glibc images and, with a made-up `ANTHROPIC_API_KEY` (documented), starts straight at the prompt
  with no questions. At every start in a fresh home it downloads `fd` and `ripgrep` into the home (9 MB); as root
  without capabilities the unpacking prints a screenful of `tar: Cannot change ownership` lines. Documented:
  `PI_SKIP_VERSION_CHECK`, `PI_OFFLINE`, `PI_CODING_AGENT_DIR` (not tried). Not on Alpine (no Node for musl).

## Question 5: an agent that asks nothing (added the same evening)

The owner named "run it with no guardrails" as one use of a sandbox. Run: `scripts/50-ask-nothing.sh` in a plain
Debian 12 container, Claude Code 2.1.346, a made-up token, no sign-in.

| Run | What happened |
|---|---|
| `claude -p … --dangerously-skip-permissions` as root | Refused: "--dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons" |
| The same with `IS_SANDBOX=1` | Accepted (went on to the provider, which refused the made-up token) |
| The same as uid 1000, no variable | Accepted |
| Interactive, uid 1000, flag, folder trusted | A warning screen first: "WARNING: Claude Code running in Bypass Permissions mode", "By proceeding, you accept all responsibility for actions taken while running in Bypass Permissions mode.", choices "No, exit" (the default) and "Yes, I accept" |
| The same with `{"skipDangerousModePermissionPrompt":true}` in `~/.claude/settings.json` | No warning; the prompt, with "bypass permissions on" |
| The same, folder not marked trusted | The folder-trust question is still asked: the flag does not answer it |
| Interactive as root with `IS_SANDBOX=1`, the setting and the trust entry | The prompt, with "bypass permissions on" |
| Interactive, no flag, folder trusted | The prompt, with a notice: "Auto mode is now Claude Code's default permission mode." |

The maker's warning screen says the mode "should only be used in a sandboxed container/VM that has restricted
internet access". Codex 0.177.4's help names `--dangerously-bypass-approvals-and-sandbox`: "Intended solely for
running in environments that are externally sandboxed" (read from `codex --help`; not run). `IS_SANDBOX` and
`skipDangerousModePermissionPrompt` were observed to work; whether the maker documents them was not checked.

Not tried: a turn that really runs a tool in this mode; Codex or OpenCode in such a mode; the app's own sandbox flags
(`--cap-drop=ALL`, read-only root) together with the flag.

## Not tried

- Any real account, key or token; a real first request; token expiry and refresh (a one-year
  `CLAUDE_CODE_OAUTH_TOKEN` is what the maker documents).
- The provider-only network: the update checks and the 401 notice may look different behind the app's proxy.
- OpenCode's self-update against a read-only binary, and a musl fill of OpenCode.
- Codex device-code and ChatGPT sign-in; whether a subscription sign-in (not an API key) can be handed over without
  the sign-in file.
- Two sandboxes writing at once (nothing is shared read-write in this recipe, so none is expected).
- Other architectures (arm64).

## Files here

- `scripts/`: `env.sh` (the sandbox flags; set `POC_DIR` to an empty working folder first), `10`–`14` (Claude Code
  volume, matrix, update behaviour, timing), `20` (first-run walks), `30`–`36` (Codex, OpenCode, Antigravity, Pi),
  `40`–`41` (made-up set-up and the ways to bring it in), `50` (the ask-nothing flag; runs by itself in a plain
  Debian container), `ptydrv.c` (a small pty driver; build it statically into
  `scripts/bin/ptydrv`), `render.py` (screen renderer), `seeds/` (the small `~/.claude.json` and `settings.json`
  files used).
- `build/`: the three Dockerfiles.
- The scripts' output (text, pty captures and rendered screens) was not kept with this copy.
