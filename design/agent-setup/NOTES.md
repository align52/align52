# Agent setup on environments: notes

Open `index.html` in a browser. It needs no server, no build step and nothing from the network.

This is a design exploration with a feasibility study behind it, made on 2026-12-14. Nothing in it is built. Every claim below is marked by where it comes from: **proof** (run that day in throwaway containers, scripts in `proofs/`), **docs** (the maker's documentation, read that day) or **code** (this repository). Where something was not tried, it says so.

## The ideas

1. **Sign in from an environment.** An agent on an environment that is not signed in opens its sign-in page in the browser on this computer, and the answer finds its way back.
2. **Install an agent.** Align52 installs an agent on an environment by running the maker's own installer.
3. **Bring my setup.** Instructions, skills, plugins and servers a person has on this computer are set up on a freshly installed agent elsewhere.
4. **Differences.** Align52 notices when the agents working on a project are set up differently.
5. **Sandbox access.** An agent in a throwaway sandbox reaches its model provider without a second sign-in.

All five need rules. They are near the end, as what Align52 keeps to. Two more sections came out of the direction: pages from any program (6) and agents in sandboxes (7).

## The direction

The owner read the first mockup and set the direction that the present one follows:

> Seamless and lightweight integration which does not let the user have to make some decisions he might not be informed about. Non technical people should be able to get the hang of it with a bit of documentation on the side. I don't want a full agent harness version control pane. I want a useful tool to distribute my agents into an environment and use them like I am used to using them. Of course we can leave options open, but it should not be infringing or require mental load. If I click a link in a client I expect it to open in my browser. `gh auth login` is interesting, and I think it's better to open that in the default browser as well.

What that changed in the mockup:

- **One way in.** A session whose agent is not on its environment offers one key, "Set up": install, sign in, bring the set-up, ready. The install command and the list of what is brought are behind quiet disclosures.
- **No rules table.** The first mockup let a person set Allow, Ask or Never for twelve actions in five kinds of place. That is gone. The rules are now what Align52 always does. Four switches remain, all with a default that needs no thought.
- **No comparison pane.** A difference from this computer is said once, in one line, where the person is working, with "Bring in line" and "Leave it".
- **Pages open.** A page a program asks for opens in the browser on this computer, as it would from a local terminal: any program, not only an agent's sign-in.
- **Sandboxes have the agents.** Nothing to install and no choice of mechanism; one sign-in made for sandboxes serves them all.
- **Nothing stays in the pane.** The owner on a line at the foot of a session ("Claude Code from this computer. Signed in for sandboxes."): nice, as long as it is not there permanently. A line that tells something leaves by itself after a few seconds or at the next key; a line that asks something waits, and can be closed.

- **The sidebar's foot.** The first frames drew a status row across the window and a gear. The owner asked for icons in place of a whole row, does not like the gear, and suggested rings that show the weekly limit. The frame now follows the second exploration, `design/sidebar-icons/index.html`, placement e2: one ring per agent filled to the share of the weekly limit used, "1 waits" only while a session waits, and a sliders key for Settings. The app already reads those limits (`core/proto/src/usage.rs`, `AgentLimits`). The owner looked at the frame with this foot and said it looks good.

How the six open decisions were settled by it:

| Decision | Outcome | Why |
|---|---|---|
| A home folder on a Windows drive under WSL | No choice. Align52 says in one sentence why it cannot run there. | Nobody should have to weigh a privacy trade-off to connect. Built and proven: see `align52-wsl2-followup.md`. |
| Pages from environments | Any program. They open by themselves when the session in front asks; otherwise they wait as one key. | "If I click a link in a client I expect it to open in my browser", `gh auth login` included. |
| A key for sandboxes | Align52 picks: an API key goes through Align52's proxy, a subscription uses its maker's token, made once. | A person cannot be asked to choose between two mechanisms. |
| What an environment is compared with | This computer. | "Use them like I am used to using them." |
| Agents in sandboxes | They are simply there: one install per agent serves every sandbox. | No decision per sandbox. |
| Updates | Agents update themselves as their makers intend. Versions are not held and not flagged. | No version management. |

**What was taken from T3 Code** (read in its public repository at commit `d74b36b3`, 2026-12-14; inspiration, nothing copied). It is liked for letting people use the agents they already have. What it does that fits here: one "Set up" per agent with numbered steps, a "Show command" disclosure and a way out to a terminal; every status line names the machine ("... is not signed in on ..."); its checks only look, and never start a server, a hook or a sign-in; it updates only an install it made itself; and where it has no setting, its documentation says so. What does not fit: it merges every agent into one conversation view through a protocol, and its approval modes, model switching and phone approval all rest on that. Align52 keeps each agent's own terminal. A phone client, which the owner does not rule out for later, would therefore have to show terminals.

## Verdicts

| Idea | Verdict | In one sentence |
|---|---|---|
| 1. Sign in from an environment | Feasible, needs building | Every agent either calls a program to open its page or prints the page and takes a pasted code; Align52 has both carriers half built. |
| 2. Install an agent | Feasible, needs building | All five official installers ran as an ordinary user; four ran unattended, Pi's needs a terminal. |
| 3. Bring my setup | Feasible, needs building; the largest piece | Files copy, plugins and servers are set up again by the agent's own commands, and three things must never be copied. Proven for Claude Code only. |
| 4. Differences | Feasible, needs building | An inventory without secrets takes 0.6 s and a comparison of two is a page of `jq`. Proven for Claude Code only. |
| 5. Sandbox access | Proven for keys; feasible for subscriptions | A proxy that adds the key works and the sandbox never holds it. A subscription uses its maker's one-year token, which the agent accepts; no real token was used. |
| 6. Pages from any program | Feasible, needs building | Of 19 common tools, 17 handed their page to a stand-in opener; the other two print a link, which is clicked. |
| 7. Agents in sandboxes | Proven for three agents, with made-up keys | One read-only install serves every sandbox in about a tenth of a second; a few small files written at start remove the first-run questions. |

## 1. Sign in from an environment

**What the agents do** (proof, in a container with no browser):

| Agent | Opens its page through | Answer returns by | Without a browser |
|---|---|---|---|
| Claude Code 2.1.346 | the program named in `BROWSER`, or an `xdg-open` on `PATH`, called once with the address | `http://localhost:<port>/callback` on the environment, a different port each time | prints a short address and "Paste code here if prompted >" |
| Codex 0.177.4 | `BROWSER` | `http://127.0.0.1:1455/auth/callback`, always port 1455 | `codex login --device-auth`: an address and a one-time code, good for 15 minutes |
| OpenCode 2.5.1 | `xdg-open` | `http://127.0.0.1:<port>/auth/callback` | takes the pasted return address |
| Antigravity 1.5.30 | `xdg-open` when there is a display | `http://localhost:<port>/auth/callback` | prints the address and takes a pasted code; it does this by itself when there is no display |
| Pi 1.10.0 | `xdg-open` | `http://localhost:53692/callback` | `--no-browser`: paste `code#state` |

So two carriers cover all five: **open an address on this computer**, and then either **reach the environment's loopback port from this computer** or **paste a code into the terminal**.

**Both returns, tried with Claude Code as far as a made-up code goes** (proof):

- *Through a carried connection.* A stream opened from outside the container to its `127.0.0.1:<port>`, with no published port, reached the agent's listener. A return with the right `state` made the agent take the code and try to exchange it with its maker itself (refused, as the code was made up). A return with a wrong `state` got `400 Invalid state parameter` and ended the attempt.
- *By a pasted code.* Typed into the terminal, a code without its `#` half was turned back with a hint; a whole `code#state` was taken and tried.
- The listener is on IPv4 loopback only, takes any `Host`, and had not given up after 17 minutes.
- The opener is started and not waited for. It must be one program with no arguments of its own. `BROWSER` wins over `xdg-open`; nothing else is tried.
- The address handed to the opener (on claude.com, with the return port in it) is not the short one shown in the terminal (on claude.ai, for the pasted code).
- `claude setup-token` and `/login` inside the agent start the same way.

**What Align52 has** (code):

- The core never sets `BROWSER` for the terminals it starts (`core/src/terminal/process.rs`). Its `open` role opens a remote folder as a project, not an address (`core/src/remote.rs`).
- The app opens an `https` address in the default browser (`host/src/open.rs`).
- The app already carries a stream to a loopback port on an environment, for dev-server previews (`host/src/targets/preview.rs`).
- "Sign in" types the agent's sign-in command into a new terminal on this computer only (`ui/src/workspace/agents.tsx`).

**On WSL the return needs nothing** (proof, this laptop, mirrored networking): a listener on the distribution's loopback answered a request from Windows on `127.0.0.1` and on `localhost`. The browser's return to `http://localhost:<port>/callback` arrives by itself; only opening the page is missing. Not tried: WSL's default networking, where Microsoft documents the same for `localhost`.

**What to build**

1. The core gives each terminal on an environment an opener: `BROWSER`, and an `xdg-open` in the shim folder it already puts on `PATH` (`core/src/roles/shim.rs`). The opener asks the laptop to open the address, as `OpenFolder` asks it to open a folder today (`core/src/remote.rs`, `host/src/targets/mod.rs`).
2. The app opens the page, and the session says which host opened. It opens by itself only when the request comes from the session in front and the address is `https`; otherwise the request waits in that session behind one key (number 4 of what Align52 keeps to).
3. If the address names a loopback return port and the environment is not reachable on it from this computer, the app listens on that port on this computer's loopback and carries the connection to the environment, until the answer has passed, the terminal that asked has ended, or ten minutes are over (number 5 of what Align52 keeps to).
4. "Sign in" on an environment's agent row starts the agent's sign-in command in a terminal there.
5. Where no opener is called, or the port is taken on this computer, or the browser is on another device: the person pastes the code into the terminal. That works today; it needs only the page opened.

**What could go wrong**

- A program on an environment asking this computer to open addresses is a way to show a person a false sign-in page. Hence numbers 4 and 5 of what Align52 keeps to: only for the session in front, only `https`, the host always said, and a return carried only to the port that page names.
- The return port is fixed inside the address. If it is taken on this computer, that attempt can only end with a pasted code, or be started again for another port.
- One stray request to the return port with a wrong `state` ends Claude Code's attempt, so the app must not test the port by connecting to it.
- Claude Code waits without end, so the app needs its own limit and has to end the command.
- Antigravity keeps its sign-in only in the system keyring (docs). A machine with no keyring service may not be able to keep it. Not tried.
- A status command says a key is present, not that it is good: a made-up key reads as "signed in" for Claude Code, OpenCode and Pi (proof).

## 2. Install an agent

**The official installers, run as an ordinary user with no administrator rights** (proof; Debian 12, x86_64):

| Agent | Command | Seconds | Size | Start-up files changed | Checks its download | Fixed version |
|---|---|---|---|---|---|---|
| Claude Code | `curl -fsSL https://claude.ai/install.sh \| bash` | 22 | 292 MB, `~/.local/bin/claude` | none; prints a `PATH` hint | SHA-256 | `bash -s 2.1.340` |
| Codex | `curl -fsSL https://chatgpt.com/codex/install.sh \| sh` | 18 | 475 MB, `~/.local/bin/codex` | `.profile` if `~/.local/bin` is not on `PATH` | SHA-256 | `CODEX_RELEASE=0.177.3` |
| OpenCode | `curl -fsSL https://opencode.ai/v2/install \| bash` | 14 | 262 MB, `~/.opencode/bin/opencode` | `.profile`; none with `--no-modify-path` | no | `VERSION=2.5.0` |
| Antigravity | `curl -fsSL https://antigravity.google/cli/install.sh \| bash` | 15 | 329 MB, `~/.local/bin/agy` | `.bashrc` and `.profile` | SHA-512, from the same host | none; it updates itself |
| Pi | `curl -fsSL https://pi.dev/install.sh \| sh` | 22 | about 400 MB with its own Node | none | Node by SHA-256 | none |

- Pi's script stops without a terminal ("No terminal detected") unless Node 22.19 or newer is already there. In a terminal it asks three questions.
- On Alpine (musl) Codex, OpenCode and Antigravity installed and ran. Pi did not: it wants `xz` through `sudo`. Stock Alpine has neither `curl` nor `bash`.
- Every version and sign-in check answers well inside the four seconds the health check allows (`core/src/agents/checks.rs`).

**What Align52 has** (code): no install hint and no install command for any agent. An environment without one says "No agent installed in {env}" and offers a shell.

**What to build**

1. One install recipe per agent, shipped with Align52 beside its `Detect` (`core/src/agents/*.rs`): the maker's command, the page it is documented on, what it needs, how to fix a version.
2. "Install" on the agent's row shows the command and runs it in a terminal on the environment that the person can watch. A terminal is needed for Pi in any case, and it is how "Sign in" works today.
3. When the terminal's command ends, the agent is looked for again. The check should also look in the places installers use (`~/.local/bin`, `~/.opencode/bin`), since a new `PATH` line does not reach a shell that is already open.

**Settled since**

- **Sandboxes.** A sandbox's image is read-only and its home is memory (`core/src/sandbox/container.rs`), so an install there is gone with the sandbox and costs 260 to 475 MB of memory. One install in a volume, mounted read-only into every sandbox, was tried and works: section 7.
- **Updates.** Four of the five update themselves, and one environment here had Claude Code 2.1.332 and another 2.1.346 on the same day. Under the direction that is left alone: versions are not held and not compared. The "Fixed version" column above stays as a fact that is not used.

## 3. Bring my setup

Proven for Claude Code (proof, two containers, made-up configuration, not signed in):

| Item | How it gets there | Why |
|---|---|---|
| Instructions (`CLAUDE.md`), skills, subagents, commands, keybindings | copied as files | plain files; after the copy an inventory shows no difference in them |
| Settings (`settings.json`) | merged key by key | the agent rewrites this file itself when a plugin or marketplace changes, so the file as a whole belongs to nobody |
| Marketplaces | `claude plugin marketplace add <source>` there, 2.3 to 2.7 s | works without a sign-in and without a terminal |
| Plugins | `claude plugin install <plugin>@<marketplace>` there, 1.8 to 2.7 s | naming them in settings (`enabledPlugins`, `extraKnownMarketplaces`) installs nothing by itself |
| MCP servers | `claude mcp add-json <name> -` there, 0.25 s | the definition travels; see the next line |
| MCP server keys | never copied; entered there, or given on standard input | they lie in clear text in `~/.claude.json` |
| This machine's identity, folder trust | never copied | a copied `~/.claude.json` gave two machines one identity, and a copied trust entry made the new machine start that folder's server unasked |
| Sign-in | never copied; see idea 5 | the maker documents no copying of it |
| Session history | never copied | belongs to the machine and its paths (not tried) |

**Whose file is it?** A small record of what Align52 wrote, each with its hash, tells four cases apart on the next copy (proof): unchanged; changed there by the person (kept); changed here (written again); changed on both sides (kept, the new one offered beside it). For `settings.json` the record has to be per key.

**What Align52 has** (code): no call that writes a file to an environment. The nearest are the core's own upload (`host/src/targets/rollout.rs`) and `Transfer::upload` (`host/src/targets/stream.rs`).

**What to build**: an inventory on this computer; a plan made of file writes and of the agent's own commands; a call on the environment's core that carries the plan out inside the agent's own configuration folder and nowhere else; the record of what was written.

**Other agents** (docs only, not tried): Codex keeps servers, plugins and marketplaces in `~/.codex/config.toml`; OpenCode installs the plugins named in `opencode.json` when it starts; Antigravity has `settings.json` and `mcp_config.json` and no list of plugins in a file; Pi has `settings.json` with `packages` and `mcp.json`.

## 4. Differences

**The inventory** (proof): one JSON document per agent and machine with the version, how it was installed, whether it is signed in and how (never a token), plugins, marketplaces, MCP servers (names; keys as "set"), a hash for each settings key and each file. It took 0.6 s. Its parts:

- `claude --version` 7 ms; `claude auth status --json` about 65 ms; `claude plugin list --json` 220 ms.
- `claude mcp list` is not usable for this: it starts every server and took 6 s with two servers and up to 30 s with one that says nothing. The inventory reads the servers from the file instead.

**The comparison** (proof) of two inventories gave:

```
Claude Code 2.1.346 here, 2.1.340 there
plugin commit-commands@claude-code-plugins enabled here, disabled there
MCP server poc-http missing there
settings key model differs
skills/poc-greeter/SKILL.md differs
```

**What to build**: the agent's health check (`core/src/agents/checks.rs`) gains the inventory; the app keeps one per environment and compares it with a reference. A difference is shown where the person looks anyway (the environment's agent row, the session's row) and is never put right silently.

**The reference is this computer** (settled by the direction: "use them like I am used to using them"). Versions are left out of the comparison, since agents update themselves. What a project says it needs (Claude Code reads plugins and servers from the project's own `.claude/settings.json` and `.mcp.json`) reaches every machine with the project and needs nothing from Align52.

## 5. Sandbox access

Four ways were tried with made-up keys (proof):

| Way | Works | Where the key is | Who in the sandbox can read it |
|---|---|---|---|
| **A proxy adds the key.** The sandbox has `ANTHROPIC_BASE_URL` pointing at the proxy and a placeholder for a key. | yes, as a bearer token and as an API key | in the proxy only | nobody: no process's environment and no file held it |
| **A token in the environment** (`CLAUDE_CODE_OAUTH_TOKEN`) | accepted by the agent | in the sandbox | any process, through `/proc` |
| **The sign-in file, mounted read-only** | read as signed in | on the sandbox's disk | anything running as the user |
| **A helper that fetches the key** (`apiKeyHelper`) | yes | in the proxy and in the agent's memory | any process that can reach the helper |

- With the proxy, a turn completed against a stand-in provider, and one request reached the real provider, which refused the made-up key. The agent sent `POST /v1/messages?beta=true` and `HEAD /api/hello` and nothing else. With `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` it tried no other host.
- The sign-in file is fragile: once it is out of date the agent tries to renew it, cannot write it back, and ends refused.
- Any process in the sandbox can use the key through the proxy while the sandbox lives. It cannot take the key away. That is the point of the design, and also its limit.

**What the makers document**: Claude Code has `claude setup-token`, a one-year token for use in containers, to be set as `CLAUDE_CODE_OAUTH_TOKEN`; it needs a paid plan and cannot reach claude.ai's connectors. Codex documents copying `~/.codex/auth.json` into a container. OpenCode has `opencode auth export` and `import`. Pi says to pass keys in the environment and not to mount its folder. Antigravity keeps its sign-in in the keyring only.

**What Align52 has** (code): the sandbox's proxy lets through only model providers' hosts on port 443 and does not open the encryption (`core/src/sandbox/proxy.rs`, `core/proto/src/sandbox.rs`). A custom model address is refused in that mode (`core/src/agents.rs`: "The Provider only sandbox network refuses a custom model address."). A key in the agent's saved start command (`NAME=value` in front of it) already reaches a sandbox.

**Not proven**: the proxy adding a subscription sign-in. The agent marks such requests with one more flag (`oauth-2025-04-20`), which the proxy would have to add, and no real sign-in was used here. Whether a maker's terms allow its sign-in to be added by a proxy is for the owner to read before this is built. With an API key the question does not arise.

**Settled by the direction**: the person is not asked which way. A subscription uses its maker's token, made once with `claude setup-token` and kept in this computer's vault (`core/src/secrets.rs`); an API key goes through Align52's proxy and never enters the sandbox. The token way is the smaller piece and comes first. A subscription sign-in added by the proxy is left out: it is not needed, and it would need the maker's terms read first.

## 6. Pages from any program

The owner: "If I click a link in a client I expect it to open in my browser", and `gh auth login` should open in the default browser as well. A link a person clicks in a terminal already does, on environments too (`ui/src/workspace/terminal.ts`, `host/src/open.rs`). New is a page that opens when a program asks for a browser.

**How 19 common tools ask** (proof; containers on the WSL 2 kernel, made-up accounts, no sign-in completed; the full tables are in `proofs/links/RESULT.md`):

- **17 handed their page to a stand-in opener.** With `BROWSER` and stand-ins named `xdg-open`, `sensible-browser`, `www-browser` and `x-www-browser`: gh, git-credential-oauth, Git Credential Manager, npm, az, aws, docker, vercel, wrangler, firebase, terraform, flyctl, heroku, pulumi and kubelogin. With one more stand-in each: stripe, which first asks `xdg-settings` whether a browser exists, and supabase, which on a WSL kernel calls only `wslview`.
- **Two start no opener.** gcloud starts nothing on a machine with no display and takes a pasted code; netlify starts nothing in a container. Both print their link, which is clicked.
- **Both halves are needed.** Seven tools ignore `BROWSER` and call `xdg-open`; npm on a WSL kernel refuses to open anything without `BROWSER`. Tools built on Node's `open` run their own copy of `xdg-open`, which honours `BROWSER` and then `www-browser`.
- **The opener has to behave.** It takes the address from its last argument (some callers pass two or four), exits 0 and returns at once: npm fails its login on any other exit, and gh, docker, terraform, flyctl, az and aws wait for it to end.
- **A stand-in named `explorer.exe` is left out.** It makes Node's `open` switch to `rundll32.exe` and ignore `BROWSER`.
- **How the answer returns.** Ten wait on a loopback port (the git helpers, az, aws, wrangler, firebase, terraform, pulumi, kubelogin, and gcloud where there is a display). The port is in the opened address's `redirect_uri` for all but pulumi, which names it in `cliSessionPort`, and kubelogin, whose page is `http://localhost:8000/` itself. Fixed ports: wrangler 8976, firebase 9005, kubelogin 8000, terraform 10000 to 10010. wrangler listens on `[::1]` only and Claude Code on IPv4 only, so a carried connection tries both. The other nine need nothing carried: a one-time code, or the tool asks its service.
- **Nothing opened unasked.** No tool opened a page before its sign-in command was given. Eight wait for Enter first.
- **Repeats.** With a failing opener, tools built on Python called up to eight stand-ins with one address. This computer drops repeats of one address within a few seconds.
- **Not https.** Only kubelogin's page, on the environment's loopback. Under number 4 of what Align52 keeps to it waits behind the key.

**What to build**, beyond section 1: the stand-ins beside the opener in the shim folder (`core/src/roles/shim.rs`), under the names above; dropping repeats on this computer; reading the return port from `redirect_uri`, with the two exceptions.

**Left alone on purpose**: gcloud would call the opener if every terminal had a display variable set, and that changes what other programs do. Its printed link and pasted code work today.

**Not tried**: a real WSL distribution (only imitated in a container; there some tools start Windows PowerShell by its full path, which opens the browser by itself); a machine with a desktop; a completed sign-in; `aws sso login` past its first request; terraform against its real host.

## 7. Agents in sandboxes

The question: can a throwaway sandbox simply have the person's agents, set up and signed in, with nothing asked? Tried for Claude Code, Codex and OpenCode with the sandbox's present flags (read-only image, memory home, no capabilities), made-up keys and tokens, and the default network in place of the provider-only one (proof).

**One install serves every sandbox.** A volume is filled once with the makers' installers in a helper container and mounted read-only into each sandbox; the start script links the agents into the memory home, as it already links two folders from the image's home.

| | |
|---|---|
| Filling the volume | Claude Code 24 s and 292 MB, Codex 17 s and 475 MB plus 25 s and 475 MB for a second package it otherwise unpacks into every sandbox's memory, OpenCode 11 s and 261 MB |
| A sandbox's start to `claude --version` | 0.85 to 1.4 s with the volume, against 0.75 to 1.1 s for the same sandbox doing nothing: about a tenth of a second |
| The same by installing inside the sandbox | 22 s and 292 MB of memory for Claude Code alone |
| Images tried | Debian 12, Ubuntu 24.04, `node:22`, `python:3.12`, as root and as other users: all three agents ran. Alpine needs its own fill for Claude Code and OpenCode; Codex's one binary serves both |
| The volume must be readable by all | a sandbox's root has no capabilities, so files readable only by their owner fail |

**An agent that cannot write next to itself tries to update into memory.** Claude Code left running in an older version downloaded the newest (305 MB) into the memory home within 150 seconds, and every sandbox would repeat that. With `DISABLE_AUTOUPDATER=1` (docs) nothing is downloaded and the home stays at 23 MB. Codex has `check_for_update_on_startup = false` (docs). So in sandboxes Align52 turns the agents' own updates off and keeps the shared install fresh itself. How often is open.

**What a fresh home asks, and what removes it:**

| Agent | Fresh home | Signed in without a browser | Asked afterwards |
|---|---|---|---|
| Claude Code | theme, sign-in method, browser sign-in | `CLAUDE_CODE_OAUTH_TOKEN` (docs), or the proxy's address with a placeholder in `ANTHROPIC_AUTH_TOKEN`. The token alone does not skip the first-run screens; one line in `~/.claude.json`, `{"hasCompletedOnboarding":true}`, does (observed; the maker's pages do not name the key) | only the folder-trust question |
| Codex | sign-in method | `codex login --with-api-key` at start, or a provider block in `config.toml` (both docs). A key in the environment alone is not enough | nothing |
| OpenCode | nothing | the provider's key in the environment (docs) | nothing |

`ANTHROPIC_API_KEY` in the environment makes Claude Code ask "Do you want to use this API key?", with "No" as the default. The proxy way therefore uses `ANTHROPIC_AUTH_TOKEN`, which asks nothing.

**Align52 answers the folder-trust question in a sandbox** (settled by the owner, 14 December 2026: "its a sandbox of course we trust, we created it"; the click is spared). The question is controlled by one entry in `~/.claude.json` (docs), and no setting, variable or flag answers it. In a sandbox the folder is always `/work` and the home is thrown away, so without that entry the person is asked in every sandbox, and the default answer is "No, exit". Align52 writes the entry into the sandbox's throwaway home. It then also covers what the project folder itself sets up for the agent (hooks, servers): they start inside the sandbox unasked. The wall is the sandbox.

**Where sandboxes stand** (the owner, the same day): a sandbox is a capability of Align52 and not its usual way of working; it should be configurable if necessary, "maybe even by agent from outside", never by an agent inside; it is for looking at software that is suspect, for an agent a person does not trust, or for running an agent with no guardrails. What the app does today, read in its code:

- **Chosen per session, never the usual place.** A new session starts on This computer; "Sandbox" is one entry under Environment in the New session sheet, shown for a Git project with a sandbox image set, and a pick lasts for that one session (`ui/src/workspace/new-session.tsx`, `environments.ts`). No setting makes it the usual place. The design keeps this.
- **Two settings, kept with the project** in Settings › Projects: the image, and the network as None, Model providers (the default) or Full (`ui/src/workspace/sandbox-settings.tsx`, `core/proto/src/sandbox.rs`). Memory, processors, the user and the folders are fixed by the app. The design adds no setting. It adds one sentence under Full: a program in the sandbox could then send the sandbox sign-in anywhere.
- **The walls.** The container starts with no capabilities, a read-only system, the project folder as its only folder and a throwaway home. No home folder, key file, Docker socket or socket of this computer's core is mounted (`core/src/sandbox/container.rs`; a test forbids the Docker socket). With the network on Full, this computer's own addresses and private networks are still refused (`core/src/sandbox/proxy.rs`).
- **Nothing inside changes them.** "Only a workspace window can manage sandboxes." (`host/src/sandbox.rs`). A session in a sandbox talks to a core of its own inside it; the project's sandbox settings are in this computer's core. Three requests do reach this computer from inside: opening a folder in a window (`remote.open`), using the speech key after it was granted, and forwarding a linked board. None changes a sandbox; each deserves a look once sandboxes are for software that is not trusted. This is a reading, not a test.
- **An agent outside.** No command an agent can run starts or changes a sandbox. Every session has the `align52` command (`core/src/main.rs`), with no word about sandboxes. A program running as the person on this computer can already change a project's record through the core's socket (`core/src/handshake.rs`), so an agent outside a sandbox would gain no power it does not have. Proposed: one more word for that command that does what the New session sheet does; Align52 says once, in the session, that an agent and not the person set a sandbox up, and with which network; a change applies to the next sandbox, and a running one keeps the walls it started with.

**An agent that works without asking.** The app already does this in every sandbox: the host turns "Allow every permission without asking" on inside it (`host/src/targets/mod.rs`), which adds each maker's flag at start (`core/src/launch.rs`: `--dangerously-skip-permissions` for Claude Code and Antigravity, `--dangerously-bypass-approvals-and-sandbox` for Codex, `--auto` for OpenCode). Outside a sandbox it is the person's own setting, off unless turned on (`ui/src/workspace/agents.tsx`). Tried in a plain container with Claude Code 2.1.346 and a made-up token (`proofs/sandbox-agents/scripts/50-ask-nothing.sh`):

- As root the flag is refused: "--dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons". With `IS_SANDBOX=1` it is accepted. The app runs a sandbox as root when its image has no ordinary user (`core/src/sandbox/container.rs`) and does not set that variable.
- With the flag, a warning screen comes first ("WARNING: Claude Code running in Bypass Permissions mode"), with "No, exit" before "Yes, I accept". With `{"skipDangerousModePermissionPrompt":true}` in the throwaway home's `settings.json` the agent goes straight to its prompt.
- The flag does not answer the folder-trust question.
- Both makers say the mode is for a sandbox: Claude Code's screen names "a sandboxed container/VM that has restricted internet access", Codex's help "environments that are externally sandboxed".

So a sandbox needs three small things written at start for Claude Code to arrive at its prompt: the folder entry, the warning's setting and, for root, the variable. The flag was tried in a plain container and the app's part read from its code; the two together, in the app's own sandbox, were not run. Whether the maker documents `IS_SANDBOX` and `skipDangerousModePermissionPrompt` was not checked.

**The person's setup in a sandbox** (Claude Code; made-up instructions, two skills, a subagent, a command, two plugins and a server). Five ways were tried. Copying the setup into the memory home at start is the only one in which nothing the agent does fails: it took 4 to 21 ms for 60 kB, everything works and is thrown away with the sandbox, and the person's files cannot be changed from inside. Read-only mounts onto the configuration folders stop the sandbox from starting as the start script is today, and where they do start, plugin commands end with "read-only file system". `CLAUDE_CONFIG_DIR` at a read-only folder starts, and then warns that the conversation is not being saved. Plugin records name the home's absolute path, so the copy has to be prepared for the sandbox's home.

**Antigravity and Pi**, briefly: Antigravity runs from such a volume and then asks for a Google sign-in, since it keeps its sign-in only in a keyring. Pi runs with its own Node on `PATH` and downloads 9 MB of tools at each start.

**What to build**: a volume per agent family that Align52 fills and refreshes with the maker's installer; one more mount and a few links in the sandbox's start (`core/src/sandbox/container.rs`); the small first-run files and the copy of the setup written into the memory home at start; the token or the proxy's address in the environment.

**Not tried**: a real account or a real first request; the provider-only network; OpenCode's update against a read-only binary; a subscription for Codex without its sign-in file; ARM.

## What Align52 keeps to

The first mockup had rules a person set. Under the direction they became what Align52 always does, with nothing to set. The mockup shows them on its page "What Align52 keeps to".

1. Align52 installs an agent only with its maker's own installer, as the person, with no administrator rights. The command can be read before it runs.
2. After installing, Align52 leaves an agent's version alone. Agents update themselves as their makers intend. (In a sandbox an agent cannot write next to itself, so Align52 refreshes the shared install: section 7.)
3. Finding out whether an agent is there and signed in only looks. It starts no server, no hook and no sign-in.
4. A page opens by itself only when a program in the session in front asks for it, only if it is `https`, and the session says which host opened. Anything else waits behind one key.
5. An answer is carried back only to the port the opened page names, only while the terminal that asked for that page runs, for that terminal's newest page, for at most four terminals of an environment at once, for at most ten minutes, and never into a sandbox. It is carried for any page that opened under number 4, by itself or by the person's key, whose address names a loopback return port: a sign-in started from the offer, one typed by hand in a session (Codex on its fixed port, OpenCode, `/login` inside an agent) and any tool of section 6 alike. Each terminal keeps its own carry: a person who sets up a new machine signs in to two or three agents one after another, each in its own tab, and a later sign-in must not take an earlier one's answer away. Four covers the three agents the offer knows and one tool more, and is the most a far end can hold here (host `answer::CARRIES`): the page of a fifth terminal still opens, and its line says so. One port of this computer is carried for one terminal of one environment at a time, and the host keeps one record of which, for every connection at once (host `answer::waits_elsewhere`). The browser hands a page's answer to whatever listens on its port here, so a page whose return port now waits for another terminal's sign-in, of another environment or of its own, never opens by itself, whichever of the two is hostile and from a sandbox too: it waits at the foot, "{program} on {environment} wants to open {host}" over "Its answer comes back on port {port} here, which now waits for a sign-in on {other environment}.", and its key "End that wait and open" says beside it that the other sign-in then gets no answer and has to start again, and that its page, if still open in the browser, would now send its answer to this page's environment (or, for a sandbox's page, reach nothing). Until the person presses, the first keeps the port and its answer; pressing ends that wait and no other (the question remembers which wait it named), reserves the port for this page in the same step, waits until it is free, opens the page and carries its answer, and the other sign-in's line says to paste its code. The sign-in whose wait the key ended is told at once, in every window, so that its line stops saying its page answers it even when this page then fails to open; if that wait's port has not closed after five seconds and this page's cannot be bound, its line says "Its answer does not reach {environment}: the sign-in whose wait you ended had not let go of port {port} yet." with the way out, not that another program holds it. If the wait it named has ended or another holds the port by then, the key ends nothing and opens nothing, and says "The sign-in that waited on port {port} has ended. Ask for the page again." (or "has changed"). A sign-in whose answer reaches its environment by the route's own forwarding (WSL, where nothing is carried) keeps its port in the same record, without a listener, while its terminal runs and for ten minutes at most, and loses it with its terminal or the connection, so that another environment's page that names the port asks first. Align52 cannot end that wait: the question's key "Take the port and open" says so, takes the port in front of it only for a page whose answer is carried and only when this computer can listen on it, and otherwise opens nothing ("Port {port} here is held for the sign-in on {environment}, which only ends there. Finish or stop it in its tab, then ask for the page again."); a page whose answer would not be carried (a sandbox's) gets no key, and its line says to finish or stop that sign-in first. A page that opens reserves its port under the same lock as the look-up that found it free, before it is opened; the entry becomes its carry's once the port is bound, and goes on every other way out (refused, bind failed, withheld for a sandbox, nothing to carry, an error). Whether the waiting sign-in is on the asker's own environment is decided by id, never by name. If the other carry ended before the page asked, the page is asked about as any other. Every line that says an answer does not come back by itself is of one family, each true for its own reason and each ending "If the page shows a code, paste it into the session.": "Its answer does not reach the sandbox.", "Its answer does not reach {environment} while four other pages wait for theirs.", "Its answer does not reach {environment}: another program on this computer holds port {port} and gets it." (a program here has the port, no carry: the answer goes to that program), "Its answer does not reach {environment}: port {port} here waits for another sign-in, which gets it." (that sign-in began to wait while the page was opened), and "Its answer does not reach {environment}: the Align52 there cannot take it on port {port}." A carry ends when the answer has passed, when its terminal ends (a sign-in's Stop and Ctrl+C in its tab end its terminal), when a newer page of that terminal takes its place, when the person ends its wait for another page, when the connection ends, or after ten minutes; a page that waited behind its key and opens after its terminal ended carries nothing, until that terminal runs again (a session resumed in it keeps its id). The host hears a terminal end or run from the environment's own records of its terminals, on the connection it already keeps to that core (host `core::Heard::Terminals`, `answer::Answers::ending`): under the Manager's lock it only takes the ids along, and what they ask of the carries costs one look-up each, off that lock, through one queue per connection that one caller or one thread works through in order, and is remembered for 256 terminals at most; a terminal of one environment never ends another's carry. When a sign-in started from the offer gets no carry for its page (its port is in use here, the environment cannot take it, four wait, or the person ended its wait for another page), its line says "Finish in your browser, then paste the code its last page shows into the sign-in tab." and no longer that the page answers the agent. Known limit: a command typed by hand in a shell and stopped there with Ctrl+C leaves the shell's terminal running, so its carry stays until the shell ends, the answer passes or its ten minutes are over. A page a sandbox asked for opens only when the person chooses it, its answer does not reach the sandbox, and the line before and after the key says so and that a code the page shows can be pasted into the session (host `answer::needs_carry`, `Answer::Withheld`).
6. Keys and sign-ins stay on this computer. A sandbox gets a sign-in only the way its maker documents, and a key only through Align52.
7. A setup is brought only into the agent's own configuration place, and Align52 keeps a record of what it wrote. What it reads is the agent's own folder too: a link there is followed only when what it fully resolves to lies inside that folder (a link to a folder that holds it is not followed), and a file that holds a key (the test for MCP servers, `secrets::redact`, or a private key) is not brought. What was left out is named: by name when one or two, by kind and count when more, after the offer's list and in the result. On the environment it writes only inside the agent's folder and never through a link (`check_path`, `apply`; tests `a_link_there_is_never_written_through` and the links test of `apply`).
8. A machine's identity, its trust in folders, its history and its servers' keys are never brought. Only in a sandbox does Align52 answer an agent's folder question itself: it made the sandbox and put the one folder there.
9. What a person changed on an environment is kept. A difference is said once, and never put right silently.
10. A machine marked as used by other people gets no setup and no help with signing in.
11. The switches live on this computer. An environment cannot change them.
12. What Align52 tells a person in a session leaves by itself once it has been seen. Only a question waits, and it can be closed.
13. A sandbox is something a person chooses for a session. Align52 never puts a session into one by itself, and no setting makes it the usual place.
14. A sandbox's walls are set from outside it: by the person, or by an agent they run outside it. Nothing inside can change them, and a running sandbox keeps the walls it started with.
15. When an agent, and not the person, set a sandbox up, Align52 says so once, with what the sandbox can reach.
16. Align52 lets an agent work without asking by itself only inside a sandbox.

Numbers 13 to 16 came from the owner's words on sandboxes (section 7). Number 13 and the first half of 14 are what the app does today.

There are four switches: bring my agents' setup to environments, open pages from environments in my browser, use my agents in sandboxes, and one for each environment (other people use this machine). All have a default that needs no thought. Number 11 follows what the app does today for start commands: they are kept in `environments.json` on the laptop and judged there (`host/src/targets/store.rs`).

## What is left for the owner

The five questions the first version of these notes ended with are settled by the direction (the table near the top). The proofs raised two that the direction does not answer by itself. The owner settled both on 14 December 2026:

1. **The folder-trust question in a sandbox.** Align52 answers it in every sandbox: "its a sandbox of course we trust, we created it", and the click is spared. (The first recommendation, to carry over the answer given on this computer, is dropped.)
2. **A subscription's token in a sandbox can be read by anything that runs there.** Accepted: "that should be fine". The help page says it in one sentence, and the network stays on Model providers unless the person opens it.

A third point came up the same evening and is settled too:

3. **The maker's warning when an agent works without asking.** Claude Code shows it at every start in a fresh home, with "No, exit" as its first answer, and its words are "you accept all responsibility for actions taken while running in Bypass Permissions mode". Align52 writes the setting that accepts it, inside a sandbox only. The app already starts every sandboxed agent in this mode, so the choice was made when sandboxes were built; the warning would only add a click to every sandbox. The owner: "I go with your recommendation."

Open since then:

- A request for an environment whose removal has no known outcome joins the connection the person started from Settings while it is being made (`life::may_join`); it never starts one.
- The helper image for the shared agent installs is pulled by its tag, not by a digest: the owner's decision.
- The setup's "no administrator rights" holds for a `sudo` or `doas` found on the PATH (`core/src/agents/install.rs`); an installer that called `/usr/bin/sudo` by its full path would reach the real one, in the visible tab. None of the five makers' installers does today.
- A refresh of a shared agent install that was stopped or failed leaves no stamp in the record: the volume may hold part of a new version, so no sandbox of another agent mounts it and the next sandbox with that agent makes it ready again first (`agents::record_fill`).
- *Built: the companion's image* (2026-12-15). The way out of a sandbox with a network, its companion container, runs `agents::HELPER_IMAGE` as its own unprivileged user `65534:65534`, whatever the project's image (`container::build_proxy_run_args`); its shell, `sha256sum`, `gzip` and the rest that check and start the proxy are that image's. Before, the companion was started from the project's own image and the user resolved for it (`--pull=never`), and that image's own `sh`, `sha256sum` and `gzip` put the proxy in place through `docker exec -i`: a project's image decided what ran as its way out. Proven with Docker (`the_companion_runs_align52s_image_whatever_the_projects_image` in `core/tests/sandbox.rs`): a project image whose `sh`, `sha256sum` and `gzip` are stand-ins that leave a mark runs its stand-in `sh` in the sandbox, but the companion shows no mark, is `HELPER_IMAGE` as `65534:65534`, and its proxy lets a provider's address through (`api.anthropic.com:443`) and refuses another; the same proof on the code before fails with all three marks in the companion. The first start on a computer without that image downloads it first, on its own with five minutes for it (`container::fetch_companion_image`); if that fails, the start stops with "Could not download {image}, the image of the sandbox's egress proxy:" and the runtime's own reason. That wait shows no stage: the start's stages appear once the start has returned, and making the download one of them needs the start split in two. On Podman the sandbox reaches the companion through a socket in a volume mounted into the companion and, read-only, into that one sandbox. Bound under the companion's `umask 077` by its own user, the socket would refuse the sandbox's relay, another user, and the relay said ready without trying it, so the sandbox looked started and could reach no provider. The socket is now made 0666 after it is bound (`proxy::bind_socket`), and the relay says ready only after one connect to it worked, otherwise the start stops with its reason (`proxy::relay`). This Podman path is written from the code and its Linux tests; Podman never ran it.
- Open decision: should the bring follow links that lead outside the agent's folder, as a dotfiles setup has them? Meanwhile they are left out and named.
- Open decision: should the helper image, which the shared agent installs and every sandbox's egress proxy run in, be pinned by digest? Meanwhile it is pulled by its tag.
- Open decision: should a worktree that comes back from a sandbox be marked, so that project settings an agent wrote there (hooks in `.claude/settings.json`, `.envrc`, package scripts) are not trusted outside the sandbox without a look? Meanwhile they are ordinary files in the worktree, and on Linux with Docker Engine they now belong to the person.

And one thing to keep in view, with no decision needed now: with the network on Full, the two accepted points meet. A program in the sandbox, or text that talks the agent into it, could send the sandbox sign-in anywhere. The design says so in one sentence at that setting. For software that is suspect, None is the one setting through which nothing leaves. Model providers lets the sandbox reach those hosts only; whether a program there could pass something to a provider under another account was not tried.

## Where a design like this breaks

Five points where a core that copies itself onto other machines usually fails, each read against the code on 2026-12-14. "Handled" means the code does it today. Everything else is on the list at the end of this section.

**1. The copy on the other machine falls behind.**

- Handled: the core on an environment is pinned. Its build name is the version plus a hash of the core's sources (`host/scripts/core-build.cjs`), it is installed at `bin/<build>/<digest>` and checked by its SHA-256 (`core/proto/src/rollout.sh`). When it is missing or differs, the right build is sent at connect without a question (`host/src/targets/rollout.rs`). Sandboxes take the same path. The app refuses a proxy of another build (`rollout.rs:372`) and a core that speaks another protocol version (`host/src/targets/mod.rs:1156`).
- Not handled: a core of an older build that is still running on the environment goes on serving. It ends by itself only 60 seconds after nothing uses it (`core/src/serve.rs:20`), so an environment with live sessions stays on the old core across any number of updates. The app compares that core's protocol version, never its build. Only this computer's own core is asked to retire (`host/src/core.rs:639`). Since built: list item 1.
- Not handled: Settings shows the proxy's build, not the running core's, so the old core cannot be seen. Since built: list item 1.
- Not handled: old builds stay on the environment's disk. `docs/core-design.md` says "Unreferenced builds are deleted at start"; no code that does this for an environment was found. Since built: list item 2.
- Not handled: the `~/.local/bin/align52` link is made once and keeps pointing at the first build (`rollout.sh:61-66`). Since built: list item 2.

**2. Signing an agent in on a machine without a browser.**

- Sections 1 and 6 are the answer: the page opens in the person's browser on this computer and the answer is carried to the environment's port. No sign-in file is ever copied.
- Built (package `signin`): the offer to sign in. A session on a WSL distribution or an SSH machine whose agent (Claude Code, Codex, OpenCode) is there and whose own status command says it is not signed in carries one line at the foot of its pane: "{agent} is not signed in on {environment}", "Then kept on {environment}, for programs that run as you and its administrators.", with "Sign in on {environment}" and a close key; the line does not wrap, and the key's hint holds the whole sentence: "The sign-in is then kept on {environment}, where every program that runs as you, and that machine's administrators, can use it." (Decided 2026-12-14: the offer is not held back for the switch "Other people use this machine"; the administrators are named instead.) The key runs the agent's own sign-in command (`claude auth login`, `codex login`, `opencode auth login`) in a new tab there; its page opens and its answer comes back as in sections 1 and 6. When the command ends the agent's status is looked at once: signed in, the tab leaves and a line says so and leaves by itself; not, the offer returns with why. Align52 ends a command that waited ten minutes. It holds no secret: the agent writes its sign-in itself (`ui/src/workspace/agent-signin.ts`). Proven with a stand-in agent in a container; not tried in the app against a real environment, nor with a real sign-in.
- Not handled: signing in once for all sandboxes; a key through Align52. Decided on 2026-12-14 (the owner goes by these unless they say otherwise; each is easy to change):
  - *The sandbox sign-in reaches a sandbox* only through the core's own channel into the agent's process environment inside it. It is never on a command line, never in `docker run -e` in either form, never in anything `docker inspect` shows, never in a file in an image or a shared volume. A program in the sandbox that runs as the same user can read it from the agent's environment: that is the told limit ("A program in the sandbox could then send your sandbox sign-in anywhere.", said today under Full in `ui/src/workspace/sandbox.ts` and `sandbox-ask.ts`).
  - *It gets into the vault* by Align52 starting `claude setup-token` itself, on this computer, in a tab, from a key whose line says that Align52 keeps this sign-in in the vault and gives it to every sandbox you open. Align52 takes the token from that command's output; the person pastes nothing. The tab closes when it is taken, and its scrollback is kept nowhere. Removal: a key in Settings that says what it does and what it means for open sandboxes. No renewal: when a sandbox's agent reports the sign-in refused or expired, it is removed and the offer returns. Only Claude Code has such a command; for Codex, OpenCode, Antigravity and Pi this is not built.
  - *A key through Align52*: one the person enters once in Settings, kept in the same vault and never shown again. A sandbox gets Align52's proxy address and a stand-in key; the proxy adds the real key and speaks TLS outward. Plain HTTP runs only between the sandbox and the proxy on the sandbox's own network. Providers: Anthropic and OpenAI. "The Provider only sandbox network refuses a custom model address." stays; the one exemption is the proxy's address when Align52 itself set it. Through the proxy a sandbox reaches nothing but those providers' model addresses, and no other program on this computer or the network can use it.
  - *Not built, and where it stops* (package `signin`, 2026-12-14). Taking the token: the only place before the window's stream, the ring and the scrollback saved on disk is the read loop of `core/src/terminal/process.rs` (`read`, the `Report::Output` send). A guard there has to know how the token looks in `claude setup-token`'s own screen, which may wrap or colour it, and that can only be seen with a real sign-in. A guard proven only with a stand-in could let a differently shaped token through to the window and to disk. So it needs either one real run whose output shape is recorded with the token taken out, or the tab's output withheld whole after the command starts, with only Align52's own line shown. Both are the owner's to choose. Delivery: the core already gives a terminal's launch environment only to its child, through a private pipe and on no command line (`core/src/terminal_owner.rs`, `child_env`), which fits the decision. What is missing is a path for this computer's host to read the vault and hand the token to a sandbox's core that the window cannot call. The key: the proxy runs in a companion container on the sandbox's network (`core/src/sandbox/proxy.rs`), and the core has no TLS library. Its web calls go through the system's `curl` with secrets on standard input (`core/src/http.rs`). Speaking TLS outward from the proxy needs either `curl` in the companion's image behind a streaming proxy, or a new dependency, which tonight's rules forbid.

**3. A project on a Windows drive under WSL is slow.**

- Handled: the home folder on a Windows drive is refused with its reason.
- Handled (package `notices`): the folder picker says "/mnt/d is the Windows drive D:, where an agent works slowly. A WSL folder such as ~/shop is faster." beside its Open key, for every drive letter, each time it shows such a folder (`discovery::windows_drive_words`). A new project on a Windows drive of a WSL environment, however it was made (the picker, a typed path, `align52 open`, a session started there), is told so once at the foot of its pane, with the Linux folder to use and a key, Copy command, that copies `cp -a -- '<folder>' ~/'<name>'` for the person to run; the line leaves by itself (`ui/src/workspace/drive-notice.ts`). New means a project id (UUID v7) less than ten minutes old; told projects are kept on this computer. Whether the environment is WSL comes from this computer's saved hops.
- Not handled: moving the project for the person; a distribution whose drives are mounted elsewhere than `/mnt` (`automount.root` in `wsl.conf`). Not tried on a real WSL distribution.

**4. Containers.**

- Sign-ins lost when a container is built again. A sandbox throws everything away on purpose (home and data on a tmpfs, read-only container, `core/src/sandbox/container.rs`); the answer is the one sign-in for all sandboxes, not built. A person's own container added as an environment keeps the core's data and the agent's sign-in in the container's own filesystem (`$HOME/.local/share/align52`, no volume): building it again loses both. Handled (package `notices`): Settings › Environments › Add environment says under the containers it found "Align52's data and the agents' sign-ins are kept inside the container: building it again removes them." Not built: keeping them in a volume, since a volume can be given to a container only when it is created, so it would be the person's own `docker run`; an open question for the owner.
- Files with the wrong owner. A sandbox runs as the image's own user, or a user of the image with an id of 1000 or more, or root (`container.rs`, `resolve_image_user`). Built (package sbx2): on Linux the sandbox's workspace runs as the owner of its project folder when the runtime is Docker Engine, and with `--userns=keep-id` as well under rootless Podman (`container.rs`, `Owner`); the core's data then moves to its own tmpfs unless the image's home is that id's already, and the companion proxy keeps the image's user. Docker Desktop on Windows and macOS, Docker Desktop for Linux and rootless Docker keep the image's user, as before: they map ownership themselves, the last two only for the container's root, so there an image with a user of its own still writes as a mapped id. Decided on 2026-12-14 (the owner, on the coordinator's recommendation): such an image is not switched to root there; to change it, `Owner::from_info` in `container.rs`. Found on the way: as root with no capabilities, a sandbox cannot write into a folder of another owner at all, so on Docker Engine an image without a user of its own could not change the project before. Tried for real with the built arguments in Docker Desktop's Linux machine on a named volume owned by 1234 (a Windows folder would hide every owner): written as 1234, a stand-in agent answers from its read-only install, and the image's root is refused. Not tried on a real Linux computer, nor with Podman.
- Dev servers. Handled: a preview reaches a port inside a container or a sandbox through the core's own channel, with no published port, also with no network (`host/src/targets/preview.rs`, `core/src/proxy/port.rs`). The proof covers a person's container and WSL; the case "Sandbox preview" (`scripts/proof/wsl2.ps1`) opens a preview of a server in a sandbox with no network. Its server was tried in such a container; the case itself has not run.

**5. Cleaning up, and seeing what runs where.**

- Not handled: there is no way to take Align52 off a machine. Removing an environment forgets it on this computer and says so: "Remote files and sessions stay on {environment}." (`ui/src/workspace/environments-pane.tsx:243`).
- Handled: sandbox containers and networks left by a crash are removed when the app starts (`host/src/sandbox.rs:36`, by label). Built (package sbx2): a container is removed with its anonymous volumes (`rm -f -v`), so the sweep takes a crashed sandbox's with it; a named one stays. At the same start the shared agent installs go that no sandbox on this computer mounted for 30 days, and those whose fill this computer never saw finish; the runtime is asked without force, so one that any container has mounted is refused, and the sweep skips while a sandbox is starting. The next sandbox that needs one fills it again. Both tried against Docker. Decided on 2026-12-14 (the owner, on the coordinator's recommendation), and one constant to change (`agents.rs`, `UNUSED_AFTER`): 30 days.
- Built (package sbx2): the stage "Getting {agent} ready for sandboxes" shows how far its fill is, as the fill knows it: the step its script is at ("Downloading", "Checking {agent}", "Finishing") and, while it downloads, the megabytes in the install so far. The makers' installers give no size before they download, so there is no percent. Its one key, "Stop and end sandbox", stops the fill and ends the sandbox; beside it: "What was downloaded is thrown away; the next sandbox with {agent} starts over." (for a weekly refresh: "{agent} keeps its last copy; the next sandbox refreshes it."). A half install never counts as filled (its stamp is written only by a fill that finished), it is thrown away once no sandbox mounts it, and no helper or lock is left. Another sandbox that waits for the same fill is not stopped with it: its row stays, and the fill begins again for it from the start. Tried against Docker with a stand-in installer.
- Partly: the sidebar lists sessions of every environment and "Stop session" works on a connected one. Settings › Environments shows no count of sessions, nothing about the core that runs there, and no way to stop it. Sessions of an environment that is offline cannot be stopped. Since built: list item 4.

**The list** (in the order I would build them; what has been built since is marked in its item):

1. Retire an environment's older core the way this computer's is retired: ask it to end when idle, say in Settings which build runs and that sessions started before the update keep the old one until they end. *Built (package `envlife`):* at connect the app keeps the build the environment's core names in its welcome, and a strictly newer app asks it `core.retire {when: idle}` (`host/src/targets/life.rs`, the same rule as `host/src/core.rs`), also a core of another protocol version before its connection is refused. Settings › Environments, in what opens from the row, says "Runs Align52 {build}." and, while it retires, "Sessions started before the update keep it until they end." Not proven against a real older core.
2. Remove builds no session uses from an environment, and repoint the `align52` link. *Built:* the start script (`core/proto/src/rollout.sh`) repoints `~/.local/bin/align52` only when it is a link it made (into `bin/<build>/<digest>/align52`), and removes each `bin/<build>` folder that has the script's entry link, is no link itself, stays inside `bin`, and that no running program's executable lies in; nothing when the data folder or `bin` is a link. Proven in a throwaway Ubuntu container with planted links (`proofs/envlife/builds.sh`, 13 checks); not on Alpine/busybox, and not through the app's own connect.
3. "Remove Align52 from {environment}": end its sessions after a question, remove the core's builds, data, stand-ins and link, and show what was removed. *Built for saved environments (package `envlife`), not for sandboxes:* the opened row offers "Remove Align52 from {environment}…"; the question, read from the environment first (core call `remote.remove` without `apply`, offered only by a core that serves an environment), names the sessions that end, that the environment leaves this computer's list, and the worktrees with unfinished work that stay. Then the core ends its sessions, runs `core/src/remove.sh` (each entry of the data folder named, no link followed or removed, nothing with a file system mounted in it removed; a worktree stays unless it is plainly one of the core's linked worktrees of a repository outside the data folder with no change, no untracked or ignored file, no submodule, no commit on no branch but Align52's and no remote, and nothing still running in it; git removes a clean one with its own record only), answers what went and what stays, and ends, writing no history or relaunch list after the removal began; this computer then forgets the environment and shows the result, which says that the worktrees' `align52/…` branches stay. Proven in throwaway containers with git and planted links, under dash and busybox (`proofs/envlife/remove.sh`, 31 checks); not through a real core. Left on purpose in the person's projects (the owner decides later whether the removal should take them): Align52's `.align52/` guide files, its block in AGENTS.md/CLAUDE.md, and its page hooks and board permissions (the hooks do nothing without `ALIGN52_TOKEN`); the core reads them before their records go, and the question and the result name them by project and kind, or say that they could not be listed. A worktree whose only extra files are ignored ones stays, build output included. While the environment removes, Settings says so and offers nothing; when the connection ends first, or after half an hour, it says that the outcome is not known and where to look, and the environment stays in the list. From the confirmation until it is forgotten nothing connects to it, and after an unknown outcome only the person, from Settings (`life::may_connect`; the reconnect loop and every connection go through it). The sandboxes' shared agent volumes are not part of it and cannot be: sandboxes run only on this computer (the host's `HostSandboxes`, `host/src/sandbox.rs`, on this computer's container runtime and data folder), so the volumes and their record `sandbox/agent-volumes.json` are never on an environment, and a sandbox's row offers no removal. Inside a sandbox they are mounted read-only at `/opt/align52/agents`, outside the data folder the script names. They go by the sweep at start (item 8), which uses that record. Agents' own files outside the data folder (hooks a setup brought) are not touched.
4. Settings › Environments: sessions per environment, the running core's build, "Stop" for a session that hangs. *Built:* the row of a saved environment opens to its core's build, its live agent sessions with "Stop session" (host calls `host.environment_sessions` and `host.environment_session_stop`; only a terminal the environment's core listed as a live session is stopped), and, when it is not connected, "{environment} is offline. Its sessions can be stopped once it is connected again." instead of a key. Plain shells are not listed; sandboxes keep their "End" key.
5. The Windows-drive notice for every drive letter and every way a folder is opened, each time for a new project, with the Linux folder it suggests. Built (package `notices`); not tried on a real WSL distribution.
6. Sandboxes on a Linux computer: make files in `/work` belong to the person (run as their id, or Podman's `keep-id`), with a test on Linux. Built; not yet tried on a real Linux computer.
7. A person's own container as an environment: say at adding that the core's data and the agents' sign-ins are gone when the container is built again, or keep them in a volume the person agrees to. The telling is built (package `notices`); the volume is not.
8. A proof case for a preview in a sandbox; sweep volumes after a crash. Built; the proof case has not run.
9. From sections 1 and 7: one sign-in for all sandboxes, a key through Align52. (The sign-in offer on environments is built: section "Where a design like this breaks", 2.)
10. Statistics across environments (below; the joining in the window is built, also for the range calendar and a project's Statistics; the sandbox's hand-over and the price list for environments are not).
11. Two accounts for one agent (below).
12. Agents that run on another maker's subscription (below).

**Agents that run on another maker's subscription** (looked up on 2026-12-14 in the makers' sources: OpenCode at tag v2.5.1 of 2026-12-09, Pi at tag v1.10.0 of 2026-12-11; nothing was tried, since no such plan is at hand and this computer's tools run on API keys).

- Pi sells no plan. It signs in to other makers' plans, and "Usage counts against the plan's limits". OpenCode signs in to a ChatGPT plan, GitHub Copilot, Google AI Ultra, and to Claude by running Claude Code on the machine ("Claude Agent"). OpenCode's own plan "Go" is not built: it needs its key read, which is the owner's decision.
- No ring for Pi or OpenCode: a limit belongs to the account they signed in to, not to the tool.

Built: a turn of OpenCode counts toward another agent's "This device" only where what the app can read says a plan paid for it. Otherwise it does not count, as before; a turn on an API key never explains a rise in a plan's limit, and no token or credential file is ever read.

- ChatGPT plan through OpenCode: toward Codex's limits, with every account of Codex as Codex's own turns. OpenCode records a turn's model as `providerID/modelID` (`packages/schema/src/session-message.ts`, `model.ts`). The plan's sign-in uses the provider `openai`, the same id as an API key (`packages/core/src/plugin/provider/chatgpt.ts`: `Provider.ID.openai`, method `chatgpt-token-sharing`; the docs' providers page: "Usage counts against your plan"). So the id alone cannot tell, and the app takes OpenCode's own word: `opencode auth list --format json`, which it already runs at detection, gives each connection's `method` (`key`, `oauth` or `external`) and never a secret (`packages/schema/src/connection.ts`, `packages/cli/src/commands/handlers/auth/list.ts`). A provider counts as paid by plan only when every connection it has is a stored `oauth` sign-in; a key beside it, stored or in the environment, leaves it unknown. The answer of the last detection applies to all turns of the estimate's window (`core/src/agents/opencode.rs`, `core/src/usage/limits.rs`).
- Claude through OpenCode: not counted again. OpenCode's `claude-agent` provider runs the installed `claude` through the Claude Agent SDK, with `persistSession` on for a chat's turns (off only for side calls such as titles), and finds the transcript in Claude Code's own folder, `<CLAUDE_CONFIG_DIR or ~/.claude>/projects/<folder>/<session>.jsonl` (`claude/query-options.ts`, `claude/sessions.ts`, `claude/io.ts`, `specs/v2/claude-agent-provider.md`). The Claude reader already counts those turns as Claude Code's, toward Claude's limit, where it reads that folder. For token totals this means the same work appears twice: under OpenCode, with `claude-agent/…` models, and under Claude Code. The totals were left as they are, since which of OpenCode's figures a Claude Code transcript repeats was not seen in a real session.
- GitHub Copilot (`github-copilot`) and Google AI Ultra (`google-ai-plan`, kept apart from `google`'s Gemini API key) have no ring: nothing is counted.

Not built for Pi: the app records no turn of Pi at all (only its hook's last request), so there is nothing to count. Pi's sessions (`~/.pi/agent/sessions/…/*.jsonl`, format version 3) and its extension events (`turn_end`, whose assistant message has `provider` and `model`) would give the provider, and `openai-codex` exists only for a ChatGPT plan (`packages/ai/src/providers/openai-codex.ts`, `isSubscription: true`; `openai`, `anthropic` and `github-copilot` take a key or a sign-in alike). But Pi documents neither as stable (`docs/session-format.md`, `docs/extensions.md` carry migration notes and no promise), and nothing in a session says whether a key or a sign-in paid. Recording Pi's turns is a change to what Statistics shows for Pi, left for a decision.

Could not be known: whether OpenCode's figures for a `claude-agent` turn repeat the Claude Code transcript's exactly; a turn's own sign-in where a provider has a plan and a key at once; whether `auth list` keeps its JSON shape (seen in 2.5.1; the app is written for 2.3, whose shape the app's own fixture has).

**Two accounts for one agent** (read on the same day). The app has no notion of an account. Limits are one row per agent (`usage_limits (agent TEXT PRIMARY KEY, …)`, `core/src/store.rs:2341`); the newest reading replaces the one before, whichever account it came from. Claude Code's limits are always asked of a plain `claude`, so they are the default sign-in's (`core/src/usage.rs:920-929`). History is read from one folder per agent: the core's own `CLAUDE_CONFIG_DIR` or `CODEX_HOME`, else the usual place (`core/src/usage.rs:104-123`).

- Possible on one computer: only through an agent's start command (its `NAME=value` words, for example another configuration folder) or the core's own variables. There is one start command per agent and no second entry for the same maker.
- Wrong today in that case: the ring, the limits, the plan and "Account" in Settings show the default account. Sessions under a second folder are missing from tokens and limits. In the same folder their tokens merge under the one agent, and "This device" comes out too high.
- This computer on one account and an environment on another: each core has its own reading and the window shows the one it is on; nothing names the account, and the two are never compared.
- What can tell accounts apart without touching a secret: Claude Code's `email` from `auth status --json`, already read but not kept (`core/src/agents/claude.rs:314`, `core/src/agents/checks.rs:213`); the configuration folder's path; the plan, which two accounts can share. For Codex only the sign-in method is read; for Antigravity nothing.

Decided by the owner for how it is shown:

- The foot keeps one ring per agent. With more than one account it shows the account used most, until that one is at 100 %; then the next account takes its place.
- The card and Statistics show the figures per account only when more than one account was detected.
- With one account, which is most people, nothing is grouped or named by account anywhere.

Built in the core (package `acct`): limits and their reading history are kept by agent and account (`usage_limits` and `usage_limit_history` keyed by account, `''` for none; migrated from the one row per agent, which the first named reading takes, so no second account appears). The account is Claude Code's email from `auth status --json`; its key is a short hash of the maker and the lower-cased email, its name the email; signed in by key or another provider there is none. `usage.read` lists one entry per account with `account` and `current`, leaves out an account with no share known any more, and estimates "elsewhere" per account, never across a reading of another account of the agent. `agents.usage` (Settings) lists the account signed in now, told by its key.

A reading is never kept under a named account when nobody could name its account:

- The regular limits reading (`get_usage`, every five minutes at most) asks who is signed in alongside, also when the reading fails. Named: that account's row takes it, as one account's row did before. A sign-in without an account (a key, another provider) or no answer: nothing goes into a named row, and no account is `current` (the folder is kept as answered by nobody).
- A session's reading (status line) goes to the account its folder was last answered to be, when it is that account's window going on. One that cannot be (a reset time moved by more than five minutes, or a share that fell by more than a point) is asked about first: one check at a time, readings that come meanwhile wait for its answer. Named: that account's. No account named: kept nowhere, and that folder is not asked again for 2 minutes, then 4, 6, 8, at most 10, until an answer names an account.
- An agent with no named row at all (Codex, Antigravity, Claude Code signed in only by key) keeps every reading as before this change, and is never asked about.

The sign-in check, the limits reading and the question of who is signed in run with the sign-in words of the agent's start command that its sessions get: its declared variables (for Claude Code `CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`; for Codex `CODEX_HOME`, `OPENAI_API_KEY`), the folder only as a whole path. The history reader follows the folder too. Sessions get Align52's hooks and status line through `--settings` at launch (`core/src/agents/claude.rs`), whatever folder they run in, so the setup that brings a person's setup to an environment (`core/src/agents/setup.rs`) and the model catalog (`core/src/agents/choices.rs`) were left as they were.

Known limits: a session still running under an older start command (another folder or token) is attributed to the account of the start command as it is now, and alternating with the new one costs a check each time (within the back-off). Another account whose windows happen to go on from the last one's (share within a point, every reset within five minutes) is taken for the last account until the next limits reading. The nameless row of before is taken by the first account named, which may not be the account that used it last.

Not built: an identity for Codex and Antigravity (none without reading a token file); a turn's own account (turns are not told apart by account; the estimate is made only between readings of one account instead); "Account" and the plan in Settings per account; the ring's choice and the per-account lines in the card and in Statistics (the UI's package); comparing accounts across environments.

**Statistics and environments** (read on the same day). Statistics, a project's Statistics and the rings in the sidebar's foot all ask one core: the one the window is on (`ui/src/workspace/statistics.tsx:33`; the host has no usage code). That core counts from the agents' own history files on its own machine (`core/src/usage.rs`).

- Counted correctly: each machine's own sessions, tokens and projects, seen when the window is on that machine. Within one machine nothing is counted twice (each message once, by its id). The weekly and five-hour percent is the maker's figure for the account, so it already holds the use on every machine of that account.
- Missing: a total over all environments, so work done on an environment is not in this computer's figures. A sandbox's use is gone when it ends (its home and the core's data are on a tmpfs, the container runs with `--rm`). An environment's core never fetches the price list (`core/src/usage/prices.rs:452`), so the value in $ may be absent there. Nothing in the view says which machine it covers.
- May be wrong: "This device" against "Elsewhere" in the limits. A rise counts as elsewhere only when no turn on this machine overlaps it, so use on another machine at the same time is taken for this device. And "This device" means the environment when the window is on one.
- For the foot's rings this means: with the window on an environment they show that environment's reading, and none when the agent is not signed in there.

To build: this computer asks every connected environment's core for its figures and adds them under the environment's name; a sandbox hands its figures to this computer's core before it ends; the price list is passed to an environment; the view names what it covers; the rings always show this computer's account reading.

Built in the window (package `statsfar`, UI only, no protocol change): Statistics asks every other online machine the same `usage.read` (same period and zone, `refresh: false`, two seconds each, again only when this core's figures change, the period changes, a machine comes or goes, or a hidden window shows again) and joins the answers with this core's (`ui/src/workspace/statistics-join.ts`): total, value, days, hours, sessions, projects, models, running sessions; limits are joined by account as before. Not counted twice: a day is the same day because every core is asked in the window's zone; a session is the agent and its own session id, and a machine that lists a session another machine already counted reads the same history folder (Windows and WSL sharing one), so that machine's figures for that agent are left out; the same account on two machines is two machines' use, and only its limits are shared (never added). A far project is its own core's and is named "{project} on {machine}". With more than one machine with figures, the period bar shows "All machines · This computer · {machine}"; with one, the page is as before. Beside the total, only when it is so: "{machine} is offline, not counted", "{machine} did not answer, not counted", "{machine} runs an older Align52, not counted", "{n} tokens from {machine} have no price". Built after it (package `stats2`, UI only, no protocol change): the range calendar's day bars ask every other online machine for each of its two months and are joined by the same join (`dayTotals`), with the machine picker's choice; a machine that did not answer a month is named beside the total. A project's figures are its own machines': a project on this machine counts this core's, a project on another machine (opened from Projects, "{project} on {machine}") counts that machine's, also in its day bars. The same repository opened on two machines is one project when the person linked them in "Project environments" ("Add {environment} to {project}"): one row in Projects and in Usage, named as this machine's, and its Statistics (from Projects or from its own page) count every linked machine, with "All machines · This computer · {machine}" when more than one has figures in it; not linked, or kept separate, it is two projects, each its machine's. Its "% of all projects" is of the total every machine counts; beside its total only its own machines are named (offline, no answer, its own tokens without a price), so a project on this machine alone has no note. Every machine that holds the project is asked for it as well (`project` in `usage.read`, the question its own window asks for its project page, which runs git there), and gives its hours (Day) and the project's own view; every machine is also asked over all its projects, so the share of all projects and the rule that counts a shared history folder once are the whole page's (a project with no session of one agent in the period no longer lets that agent count twice in the share). One truth per machine: a far machine counts in a view only when every question the view put to it (the period, the project's, the calendar's two months while it shows) has its answer; otherwise it is left out of that view whole, the bars still add up to the total, and it is named beside the total. Limits do not follow the machine picker: they are an account's, joined by account, and picking a machine alone no longer puts that machine's readings in this machine's place. A session's "Weekly x %" (the new-session controls) is the account signed in where the session runs (the core the window is on, asked anew when the window moves to another machine, never another machine's last reading), and names that account only when more than one account of the agent is known on any machine. Not built: pricing a far core's tokens with this core's list (the answer has the tokens by kind and model, but the window has no price list; it needs an additive call, for example `usage.prices` giving `{model, input, output, cache_read, cache_write}` per million, or the core joining the far answers itself); the sandbox's figures (its home and the core's data are on a tmpfs and the container runs with `--rm`, `core/src/sandbox/container.rs`: counting them needs the sandbox's core asked for its figures before the container is removed and this core keeping them, or the agents' history on a kept volume, both in `core/src/sandbox` and the core's store); joining the same folder opened as two projects on two machines into one row when the person has not linked them.

## Not tried

- A complete sign-in with a real account, for any agent.
- The proxy with a real key or a real subscription sign-in.
- Copying a setup and comparing inventories for Codex, OpenCode, Antigravity and Pi.
- macOS and Windows as the machine an agent is installed on; ARM.
- Antigravity's sign-in on a machine with no keyring service.
- WSL with its default networking.
- The stand-in opener on a real WSL distribution, an SSH machine or a machine with a desktop: it ran in containers only.
- Sandboxes with the shared install behind the provider-only network; a subscription for Codex without its sign-in file.
- Anything in the mockup as a product: no screen of it is built.

## The proofs

`proofs/` holds the scripts that were run, with made-up values only: the key-adding proxy and the stand-in provider, the inventory, the comparison, the copy with its record, the sign-in probes, the installer runs, the stand-in opener with one run per tool (`links/`) and the shared install for sandboxes (`sandbox-agents/`). They ran in throwaway Linux containers on Docker Desktop; none touches a real account or a real configuration.
