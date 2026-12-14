# The proofs

The scripts behind `../NOTES.md`, as they were run on 2026-12-14. Every value in them that looks like a key, a token or a code is made up. None signs in anywhere, and none reads a real configuration.

They ran in throwaway Linux containers on Docker Desktop (Debian 12, x86_64; Alpine 3.21 for the musl runs). `Dockerfile` builds the image most of them start from: a plain user `dev` with Claude Code installed by its maker's own script, and `python3`, `jq` and `socat` for the probes. The scripts need LF line endings.

| Folder | What it shows | Start with |
|---|---|---|
| `sign-in/` | How Claude Code's sign-in starts on a machine with no browser, and both ways for the answer to come back | `q1.sh` (the return port), `host-q2.sh` (a connection carried from outside, run on the host), `q3456.sh` (the pasted code, the opener, `xdg-open`, `setup-token`) |
| `sandbox/` | Four ways to give an agent in a sandbox its key, and where the key can then be read | `gateway.py` (the proxy that adds the key), `stub.py` (a stand-in provider that records what reaches it), `scan.sh` (looks for the key inside the sandbox) |
| `setup/` | Copying a made-up Claude Code setup to a fresh machine, and comparing two machines | `claude-inventory.sh` (one JSON document per machine, no secret in it), `claude-drift.jq` (compares two), `claude-apply.sh` (copies files and records what it wrote), `rep.sh` (the copy experiments); `out/` has an inventory of each machine and their comparison |
| `installers/` | The official installers of Codex, OpenCode, Antigravity and Pi, run as an ordinary user | `inst.sh` (fetch, look, run, measure), `ptydrive.py` (answers Pi's questions in a terminal); the `out-*.txt` files are the installers' own output |
| `links/` | How 19 common tools and 11 opener libraries ask for a browser, whether a stand-in opener catches them, and how the answer returns | `RESULT.md` (both tables and the answers), `standin.sh` (the stand-in opener), `run.sh` and `runtools.sh` (one run per tool), `tools/` (how each tool is started), `docker/` (the images) |
| `sandbox-agents/` | One install of an agent in a read-only volume serving every sandbox, what a fresh home asks, and five ways to bring a made-up setup in | `RESULT.md` (what was found), `scripts/env.sh` (the sandbox's flags), `scripts/10-fill-claude.sh` and `scripts/30-fill-others.sh` (fill the volume), `scripts/41-setup-modes.sh` (the setup) |

`envlife/remove.sh` does the same for the removal script (`core/src/remove.sh`, mounted at `/core`; needs git and perl, so `rust:bookworm`, or `alpine:3` with both added): what goes, which worktrees stay with their unfinished work, and that links, other files, other worktrees' records and what is on a mounted file system stay: `docker run --rm --tmpfs /srv/a52dev-remove5/.local/share/align52/package-pictures/mnt -v <repo>/core/src:/core:ro -v <this folder>/envlife:/proof:ro rust:bookworm sh /proof/remove.sh`. `envlife/builds.sh` runs the real start script (`core/proto/src/rollout.sh`) on a made-up home in a throwaway container and checks which older builds it removes, which it keeps (a running core's, links, folders it did not make) and when it repoints the `align52` link: `docker run --rm --network none -v <this folder>/envlife:/proof:ro -v <repo>/core/proto/src:/rollout:ro ubuntu:24.04 sh /proof/builds.sh`.

What these do not show is listed in `../NOTES.md` under "Not tried".
