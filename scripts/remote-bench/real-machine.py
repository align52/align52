"""Opt-in, headless real-machine checks. Explicitly restricted to the owner's test alias."""

import argparse
import contextlib
import hashlib
import json
import os
import queue
import re
import select
import shlex
import signal
import socket
import struct
import subprocess as sp
import sys
import tempfile
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import board

ROOT = Path(__file__).resolve().parents[2]
ALIAS = os.environ.get("A52RT_SSH_HOST", "")
CURRENT = ROOT / "build/remote-linux"
PREVIOUS = ROOT / "build/previous-linux"
CORE = Path(os.environ.get("A52RT_CORE", ROOT / "core/target/debug/align52"))
SSH = [
    "/usr/bin/ssh",
    "-T",
    "-oBatchMode=yes",
    "-oStrictHostKeyChecking=yes",
    "-oUpdateHostKeys=no",
    "-oForwardAgent=no",
    "-oControlPath=none",
    "-oControlMaster=no",
    "-oControlPersist=no",
    "-oForkAfterAuthentication=no",
    "-oClearAllForwardings=yes",
    "-oConnectTimeout=10",
]
TEST = "targets::tests::real_machine::real_machine_link"


def say(*args):
    print(*args, flush=True)


ADMIN = []
NAMESPACE = []


def remote(command, *, data=None, limit=30):
    if NAMESPACE:
        command = shlex.join([*NAMESPACE, "sh", "-c", command])
    return sp.run(
        [SSH[0], *ADMIN, *SSH[1:], "--", ALIAS, command],
        input=data,
        capture_output=True,
        check=True,
        timeout=limit,
    ).stdout


# Inspect only the executable path to identify this run. pidfds keep the
# signal and exit barrier attached to the same process, even across PID reuse.
CLEAN = """
import os, select, shutil, signal, sys, pathlib
root = pathlib.Path(sys.argv[1]).resolve(strict=True)
assert root.parent == pathlib.Path.home() and root.name.startswith("a52rt-")
for proc in pathlib.Path('/proc').glob('[0-9]*'):
    try:
        fd = os.pidfd_open(int(proc.name))
    except ProcessLookupError:
        continue
    try:
        try:
            owned = any((proc / field).resolve().is_relative_to(root) for field in ('cwd', 'exe'))
        except (OSError, RuntimeError):
            continue
        if owned:
            signal.pidfd_send_signal(fd, signal.SIGTERM)
            assert select.select([fd], [], [], 12)[0], "test core survived shutdown"
    except ProcessLookupError:
        pass
    finally:
        os.close(fd)
# Claude uses an additional per-project directory outside HOME on Linux.
# The shared UID directory can also contain the owner's other projects.
base = pathlib.Path('/tmp') / f'claude-{os.getuid()}'
if base.is_dir() and not base.is_symlink() and base.stat().st_uid == os.getuid():
    scratch = base / str(root / 'repo').replace('/', '-')
    if scratch.is_dir() and not scratch.is_symlink():
        shutil.rmtree(scratch)
    assert not scratch.exists()

"""

# The wrapper sets HOME only on the final remote command. OpenSSH still uses
# the product's composed argv, known host, agent and unmodified rollout script.
WRAPPER = """#!/usr/bin/python3
import os, sys, shlex
from pathlib import Path
args = sys.argv[1:]
if args == ["-V"]:
    os.execv("/usr/bin/ssh", ["ssh", "-V"])
assert args[-2] == os.environ["A52RT_SSH_HOST"] and args[-3] == "--"
root = Path(os.environ["HOME"])
(root / "ssh.pid").write_text(str(os.getpid()))
if (root / "offline").exists():
    sys.exit(75)
args[-1] = "ulimit -c 0; export HOME=" + shlex.quote(os.environ["A52RT_REMOTE_HOME"]) + "; " + args[-1]
if "A52RT_MOUNT_PID" in os.environ:
    pid = str(int(os.environ["A52RT_MOUNT_PID"]))
    args[-1] = shlex.join(["nsenter", "--target", pid, "--user", "--mount",
                           "--preserve-credentials", "sh", "-c", args[-1]])
os.execv("/usr/bin/ssh", ["ssh", "-oBatchMode=yes", "-oStrictHostKeyChecking=yes",
                          "-oUpdateHostKeys=no", *args])
"""


class TransportUnavailable(Exception):
    pass


class Bench:
    def __init__(self, area, guest, executable, real_home):
        self.home, self.guest, self.exe = area, guest, executable
        self.folder = guest + "/repo"
        self.device = {
            "device": board.uid(),
            "key": os.urandom(32).hex(),
            "register": {"name": "real-machine bench"},
        }
        (area / "bin").mkdir()
        wrapper = area / "bin/ssh"
        wrapper.write_text(WRAPPER)
        wrapper.chmod(0o700)
        (area / "config").write_text('Host *\n  Include "' + str(real_home / ".ssh/config") + '"\n')
        self.env = {
            "HOME": str(area),
            "TMPDIR": str(area),
            "PATH": str(area / "bin") + ":" + os.defpath,
            "SSH_AUTH_SOCK": os.environ["SSH_AUTH_SOCK"],
            "A52RT_REMOTE_HOME": guest,
            "A52RT_SSH_HOST": ALIAS,
            "A52RT_CORE": str(CORE),
        }
        if NAMESPACE:
            self.env["A52RT_MOUNT_PID"] = NAMESPACE[2]
        self.peer = None

    @contextlib.contextmanager
    def link(self, resources=CURRENT, container=None):
        env = dict(
            self.env, A52RT_ARTIFACTS=str(resources), A52RT_EXPECT_HOME="/root" if container else self.guest
        )
        if container:
            env["A52RT_CONTAINER"] = container
        path = self.home / "link"
        path.unlink(missing_ok=True)
        with sp.Popen(
            [self.exe, "--ignored", "--exact", TEST, "--nocapture"],
            env=env,
            stdout=sp.PIPE,
            stderr=sp.STDOUT,
            bufsize=0,
        ) as proc:
            try:
                line = b""
                end = time.monotonic() + 80
                while b"A52RT READY " not in line:
                    assert select.select([proc.stdout], [], [], max(0, end - time.monotonic()))[0], (
                        "rollout timed out"
                    )
                    line = proc.stdout.readline()
                    if not line:
                        raise TransportUnavailable("The host test ended before the mux handshake.")
                    if line.startswith(b"A52RT RETRY "):
                        self.delays = [int(n) for n in line.split()[2:]]
                self.upload, self.ms = map(int, line.split(b"A52RT READY ")[1].split())
                with contextlib.ExitStack() as stack:
                    self.connections = stack
                    self.peer = self.connect()
                    yield self.peer
            finally:
                self.peer = None
                if path.exists() and proc.poll() is None:
                    with contextlib.suppress(OSError), self.socket(b"Q"):
                        pass
                try:
                    code = proc.wait(timeout=6)
                except sp.TimeoutExpired:
                    proc.kill()
                    proc.wait()
                    raise
                if code and path.exists():
                    raise RuntimeError("The headless transport driver failed.")

    def socket(self, op):
        s = socket.socket(socket.AF_UNIX)
        s.settimeout(20)
        try:
            s.connect(str(self.home / "link"))
            s.sendall(op)
            return s
        except BaseException:
            s.close()
            raise

    def open_stream(self):
        s = self.connections.enter_context(self.socket(b"H"))
        s.settimeout(None)
        r = self.connections.enter_context(s.makefile("rb"))
        w = self.connections.enter_context(s.makefile("wb"))
        self.connections.callback(disconnect, s)
        return r, w

    def connect(self, role="host"):
        return board.Peer(*self.open_stream(), self.device, role)


def disconnect(s):
    with contextlib.suppress(OSError):
        s.shutdown(socket.SHUT_RDWR)


def project(peer, folder):
    project_id = board.uid()
    assert peer.call("project.add", {"id": project_id, "folder": folder}) == project_id
    return project_id


def shell(peer, project_id, term=None):
    args = {"id": term or board.uid(), "cols": 92, "rows": 27, "credit": 524288}
    if term is None:
        args["start"] = {"project": project_id}
    started = time.monotonic()
    stream = peer.call("terminal.open", args)["s"]
    peer.put(stream, "stty -echo; printf 'shell-%s\\n' ready\n")
    peer.text(b"shell-ready")
    return args["id"], stream, round(1000 * (time.monotonic() - started))


def rollout(b):
    reports = []
    for resources, cold in [(PREVIOUS, True), (PREVIOUS, False), (CURRENT, True)]:
        if reports:
            time.sleep(35)  # Space independent authentications on the owner’s endpoint.
        manifest = json.loads((resources / "manifest.json").read_text())
        info = manifest["targets"]["x86_64-unknown-linux-musl"]
        before = time.monotonic()
        with b.link(resources) as peer:
            peer.call("core.status")
            elapsed = round(1000 * (time.monotonic() - before))
            assert b.upload == (info["gzip"]["size"] if cold else 0)
            image = b.guest + "/.local/share/align52/bin/" + manifest["build"] + "/align52"
            assert remote("sha256sum " + shlex.quote(image)).split()[0].decode() == info["binary"]["sha256"]
            reports.append((image, info["binary"]["sha256"]))
            say("rollout", manifest["build"], b.upload, "bytes", b.ms, "ms to mux", elapsed, "ms to status")
    assert reports[0] == reports[1] and reports[0][1] != reports[2][1]
    for path, digest in reports[::2]:
        assert remote("sha256sum " + shlex.quote(path)).split()[0].decode() == digest


class Window:
    def __init__(self, bench, project_id, mode, terminal=""):
        env = dict(
            os.environ,
            HOME=str(bench.home),
            TMPDIR=str(bench.home),
            PLAYWRIGHT_BROWSERS_PATH=str(Path.home() / "Library/Caches/ms-playwright"),
        )
        self.proc = sp.Popen(
            [
                "node",
                str(ROOT / "scripts/remote-bench/real-window.cjs"),
                str(bench.home / "link"),
                project_id,
                mode,
                terminal,
            ],
            stdin=sp.PIPE,
            stdout=sp.PIPE,
            stderr=sp.STDOUT,
            bufsize=0,
            env=env,
        )

    def line(self, prefix, timeout=35):
        end = time.monotonic() + timeout
        while select.select([self.proc.stdout], [], [], max(0, end - time.monotonic()))[0]:
            line = self.proc.stdout.readline().decode().strip()
            if not line:
                break
            if line.startswith("WINDOW "):
                say(line)
                if line.startswith("WINDOW " + prefix):
                    return line.split()[-1]
            elif "Timeout" in line or "Error" in line or "failed" in line:
                say(line[:300])
        raise RuntimeError("The headless window did not reach " + prefix)

    def tell(self, action):
        self.proc.stdin.write((action + "\n").encode())
        self.proc.stdin.flush()
        self.line(action.split()[0] + " ok")

    def close(self):
        if self.proc.poll() is None:
            self.proc.stdin.close()
            try:
                self.proc.wait(timeout=5)
            except sp.TimeoutExpired:
                self.proc.terminate()
                self.proc.wait(timeout=8)


def terminal(b):
    with b.link() as peer:
        pid = project(peer, b.folder)
        w = Window(b, pid, "terminal")
        try:
            w.line("terminal")
            w.line("resize")
            assert w.proc.wait(timeout=10) == 0
        finally:
            w.close()


def loss(b):
    with contextlib.ExitStack() as stack:
        link = contextlib.ExitStack()
        stack.callback(link.close)
        peer = link.enter_context(b.link())
        pid = project(peer, b.folder)
        w = Window(b, pid, "loss")
        stack.callback(w.close)
        term = w.line("terminal")
        for generation, seconds in enumerate([30, 300, 0], 2):
            stream = peer.call("terminal.open", {"id": term, "cols": 92, "rows": 27, "credit": 524288})["s"]
            marker = "away-" + str(generation)
            gate = b.guest + "/gate" + str(generation)
            remote("mkfifo " + gate)
            peer.put(stream, "read go < " + gate + "; printf 'away-%s\\n' " + str(generation) + "\n")
            ssh_pid = int((b.home / "ssh.pid").read_text())
            assert (
                sp.check_output(["ps", "-p", str(ssh_pid), "-o", "comm="], text=True).strip().endswith("ssh")
            )
            offline = b.home / "offline"
            offline.touch()
            os.kill(ssh_pid, signal.SIGKILL)
            cut = time.monotonic()
            peer.thread.join(12)
            assert not peer.thread.is_alive()
            w.tell("lost")
            link.close()

            def reconnect(deadline, generation):
                # The native retry loop owns an AppHandle. Use its backoff
                # sequence with real rollout attempts in the offscreen host.
                attempts = 0
                while time.monotonic() < deadline:
                    time.sleep(b.delays[min(attempts, len(b.delays) - 1)])
                    attempts += 1
                    try:
                        fresh = link.enter_context(b.link())
                    except TransportUnavailable:
                        continue
                    w.tell("back " + str(generation))
                    return fresh, attempts
                raise TimeoutError("The link did not reconnect.")

            with ThreadPoolExecutor(max_workers=1) as supervisor:
                recovery = supervisor.submit(reconnect, cut + seconds + 90, generation)
                try:
                    remote("timeout 10 sh -c " + shlex.quote("echo go > " + gate))
                    time.sleep(max(0, seconds - (time.monotonic() - cut)))
                finally:
                    returned = time.monotonic()
                    offline.unlink()
                peer, attempts = recovery.result(timeout=90)
            peer.call("sub", {"collections": ["terminals"]})
            assert peer.watch.get("terminals", {}).get(term, {}).get("state") == "running"
            w.tell("screen " + marker)
            assert seconds == 0 or attempts > 1
            say(
                "outage",
                round(returned - cut, 3),
                "s;",
                attempts,
                "attempts; restore to rendered replay",
                round(1000 * (time.monotonic() - returned)),
                "ms",
            )
        peer.call("terminal.stop", {"id": term})


def preview(b):
    with b.link() as peer, contextlib.ExitStack() as stack:
        pid = project(peer, b.folder)
        w = Window(b, pid, "preview")
        stack.callback(w.close)
        term = w.line("terminal")
        stream = peer.call("terminal.open", {"id": term, "cols": 92, "rows": 27, "credit": 524288})["s"]
        remote("printf 'VM-preview-body' > " + b.folder + "/index.html")
        peer.put(stream, "python3 -u -m http.server 0 --bind 127.0.0.1\n")
        out = peer.text(b" (http")
        port = int(re.search(rb"port (\d+) ", out).group(1))
        preview_id = peer.call("preview.open", {"terminal": term, "target": f"http://127.0.0.1:{port}/"})
        w.tell("preview " + preview_id)
        with (
            b.socket(b"V" + struct.pack(">H", port) + uuid.UUID(preview_id).bytes) as browser,
            browser.makefile("rb") as reader,
        ):
            (size,) = struct.unpack(">I", board.exact(reader, 4))
            assert size <= 65536
            reply = board.exact(reader, size)
            assert b"200 OK" in reply and reply.endswith(b"VM-preview-body")
            peer.call("terminal.stop", {"id": term})
            end = time.monotonic() + 15
            while time.monotonic() < end:
                peer.call("sub", {"collections": ["terminals"]})
                if peer.watch["terminals"][term]["state"] != "running":
                    break
                time.sleep(0.05)
            peer.call("delete", {"c": "terminals", "id": term})
            snapshot = b.connect("page")
            snapshot.call("sub", {"collections": ["previews", "terminals"]})
            assert preview_id not in snapshot.watch.get("previews", {}) and term not in snapshot.watch.get(
                "terminals", {}
            )
            assert reader.read(1) == b"X"
        say("real preview HTTP 200, 15 body bytes, preview and terminal removed, held tunnel closed")


def login(b):
    h = b.guest
    # The marker probe stands at the agent's exec boundary. It reads only
    # the three named inert variables, including in the real interactive launch.
    script = b"""#!/bin/sh
printf '%s/%s/%s\\n' "${A52RT_RC:-absent}" "${A52RT_PROFILE:-absent}" "${A52RT_BASH_PROFILE:-absent}" > "$HOME/agent-markers"
case " $* " in
 *" app-server "*|*" --version "*) exec /usr/bin/codex "$@";;
 *) printf 'agent-%s\\n' boundary;;
esac
"""
    path = h + "/.local/bin/codex"
    remote(
        f'''set -eu
umask 077
cat > {path}
test "$(sha256sum < {path} | cut -d' ' -f1)" = {hashlib.sha256(script).hexdigest()}
chmod 700 {path}
ln -s "$HOME/.local/bin/claude" "{h}/.local/bin/claude"
printf 'export A52RT_RC=rc\\n' > {h}/.bashrc
printf 'export A52RT_PROFILE=profile\\n' > {h}/.profile
printf 'export PATH="$HOME/.local/bin:$PATH"\\nexport A52RT_BASH_PROFILE=bashprofile\\n' > {h}/.bash_profile
git init -q {b.folder}''',
        data=script,
    )
    with b.link() as peer:
        pid = project(peer, b.folder)
        term, stream, _ = shell(peer, pid)
        # Test profile selection in the disposable home, including Bash's fallback.
        peer.put(
            stream,
            """bash -lc 'printf "login1=%s/%s/%s\\n" "${A52RT_RC:-absent}" "${A52RT_PROFILE:-absent}" "${A52RT_BASH_PROFILE:-absent}"'\n""",
        )
        peer.text(b"login1=absent/absent/bashprofile")
        peer.put(
            stream,
            """mv "$HOME/.bash_profile" "$HOME/saved"; env -u A52RT_BASH_PROFILE bash -lc 'printf "login2=%s/%s/%s\\n" "${A52RT_RC:-absent}" "${A52RT_PROFILE:-absent}" "${A52RT_BASH_PROFILE:-absent}"'; mv "$HOME/saved" "$HOME/.bash_profile"\n""",
        )
        peer.text(b"login2=absent/profile/absent")
        # No prompt, network action or credentials are needed to reproduce shim adoption.
        peer.call("sub", {"collections": ["sessions", "terminals"]})
        peer.put(stream, "codex --no-alt-screen\n")
        buf = peer.text(b"agent-boundary")
        if match := re.search(
            rb"Codex listed [0-9]+ of the [0-9]+ hooks Align52 attaches, so none was trusted", buf
        ):
            say("shim diagnostic", match[0].decode())
        say("agent version", remote("HOME=" + shlex.quote(h) + " /usr/bin/codex --version").decode().strip())
        observed = remote("cat " + h + "/agent-markers").strip()
        assert observed == b"absent/absent/bashprofile"
        say("agent exec inherits absent/absent/bashprofile from shell")
        peer.call("terminal.stop", {"id": term})
        # Core-direct argv does not run Bash startup files.
        direct = board.uid()
        peer.call(
            "terminal.open",
            {
                "id": direct,
                "start": {"project": pid, "argv": [path, "--version"]},
                "cols": 90,
                "rows": 30,
                "credit": 524288,
            },
        )
        peer.text(b"codex-cli")
        assert remote("cat " + h + "/agent-markers").strip() == b"absent/absent/bashprofile"
        say("core-direct agent exec inherits absent/absent/bashprofile")


def agent_home(b):
    # Reproduce only the two user-local executable paths and sign-ins on the
    # VM. A CLI refreshing its private copy cannot modify the owner's file.
    h = shlex.quote(b.guest)
    remote(f'''set -eu
umask 077
mkdir {h}/.codex {h}/.claude
for name in claude agy; do
    ln -s "$HOME/.local/bin/$name" {h}/.local/bin/$name
done
install -m 600 "$HOME/.codex/auth.json" {h}/.codex/auth.json
install -m 600 "$HOME/.claude/.credentials.json" {h}/.claude/.credentials.json
python3 -c 'import json, pathlib, sys
source = pathlib.Path.home() / ".claude.json"
if source.is_file() and json.loads(source.read_text()).get("hasCompletedOnboarding") is True:
    (pathlib.Path(sys.argv[1]) / ".claude.json").write_text(json.dumps(dict(hasCompletedOnboarding=True)))' {h}
git init -q {shlex.quote(b.folder)}''')

    # The login profile alone makes these wrappers discoverable. Each records
    # only a boolean observation at the executable boundary.
    remote(f'mkdir {h}/agent-bin; '
           f'''printf 'ulimit -c 0\\nulimit -f 65536\\nexport DISABLE_AUTOUPDATER=1\\nexport PATH="$HOME/agent-bin:$HOME/.local/bin:$PATH"\\nexport A52_PROFILE=1\\n' > {h}/.bash_profile''')
    for name in ("claude", "codex"):
        binary = remote(f'''if test {name} = codex; then command -v codex; else printf %s "$HOME/.local/bin/claude"; fi''').decode().strip()
        script = ("#!/bin/sh\n" +
            'test "${A52_PROFILE:-}" = 1 || exit 74\n' +
            'case " $* " in *" --version "*|*" app-server "*|*" login status "*|*" auth status "*) '
            'test -z "${A52_MARK+x}" || exit 75;; *) '
            'if test "${A52_MARK:-}" = 1; then for last do :; done; printf %s "$last" | sha256sum | cut -d" " -f1 > "$HOME/arg-' + name + '"; printf yes > "$HOME/marked-' + name + '"; fi;; esac\n' +
            "exec " + shlex.quote(binary) + ' "$@"\n').encode()
        dst = h + "/agent-bin/" + name
        digest = hashlib.sha256(script).hexdigest()
        remote(f"""cat > {dst} && set -- $(sha256sum < {dst}) && test "$1" = {digest} && chmod 700 {dst}""", data=script)


def agent_inventory(peer):
    rows = peer.call("agents.detect", {"unchecked": False})["agents"]
    for row in rows:
        if row["id"] in {"agy", "claude", "codex"}:
            say(row["id"], "installed", row["installed"], "supported", row["supported"],
                "version", row.get("version"), "signed in", row.get("signed_in"),
                "command failed", bool(row.get("command_fails")))
    return {r["id"]: r for r in rows}


def agent_storage(b):
    # Reproduce only the version probe, without provider sign-ins. Inspect ELF
    # program headers, never memory contents. A piped/absolute dump collector
    # would escape the accounting mount, so refuse that configuration.
    probe = r"""import errno, os, pathlib, resource, shutil, struct, subprocess, sys
root = pathlib.Path(sys.argv[1])
with (root / "capacity-test").open("xb") as file:
    try:
        os.posix_fallocate(file.fileno(), 0, 500_000_000)
    except OSError as err:
        assert err.errno == errno.ENOSPC, err.errno
    else:
        raise AssertionError("The home admitted 500 MB")
(root / "capacity-test").unlink()
pattern = pathlib.Path("/proc/sys/kernel/core_pattern").read_text().strip()
assert pattern in ("core", "core.%p"), "The kernel would send the dump outside the disposable folder"
exe = shutil.which("agy") or str(pathlib.Path.home() / ".local/bin/agy")
limit = 16 * 1024**2
def bounded():
    resource.setrlimit(resource.RLIMIT_CORE, (limit, limit))
result = subprocess.run([exe, "--version"], cwd=root, env={"HOME":str(root), "PATH":os.defpath,
    "DISABLE_AUTOUPDATER":"1"}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10, preexec_fn=bounded)
print("Antigravity version probe exit", result.returncode)
if result.returncode < 0:
    dump, = root.glob("core*")
    with dump.open("rb") as file:
        header = file.read(64)
        assert header[:6] == b"\x7fELF\x02\x01" and int.from_bytes(header[16:18], "little") == 4
        file.seek(struct.unpack_from("<Q", header, 32)[0])
        size, count = struct.unpack_from("<HH", header, 54)
        assert size == 56 and count < 0xffff
        end = max(row[2] + row[5] for row in struct.iter_unpack("<IIQQQQQQ", file.read(size * count)))
    print("ELF core bytes retained", dump.stat().st_size, "full declared end", end)
    assert dump.stat().st_size <= limit
"""
    say(remote(shlex.join(["python3", "-c", probe, b.guest])).decode().strip())


def inventory(b):
    agent_home(b)
    with b.link() as peer:
        pid = project(peer, b.folder)
        rows = agent_inventory(peer)
        window = Window(b, pid, "inventory")
        try:
            window.line("inventory")
            assert window.proc.wait(timeout=15) == 0
        finally:
            window.close()
        assert all(rows[name]["installed"] for name in ("claude", "codex", "agy"))


def agents(b, names=("codex", "claude"), *, compact_codex=False, argument_check=False):
    agent_home(b)
    if compact_codex:
        # Exercise the recorded blank-row layout on the disposable profile.
        remote("cat > " + shlex.quote(b.guest + "/.codex/config.toml"),
               data=b"check_for_update_on_startup = false\n[tui]\nstatus_line = []\n")
    b.env["A52RT_E1"] = "1"
    with b.link() as peer:
        rows = agent_inventory(peer)
        failures = []
        for agent in names:
            if rows[agent].get("signed_in") is not True:
                failures.append(agent + " sign-in unverified")
                continue
            folder = b.folder + "-" + agent
            remote("git init -q " + shlex.quote(folder))
            pid = project(peer, folder)
            window = Window(b, pid, "argument-check" if argument_check else "agent", agent)
            try:
                window.line("verified", timeout=140)
                assert window.proc.wait(timeout=10) == 0
                assert remote("cat " + b.guest + "/marked-" + agent) == b"yes"
                prompt = """--"Grüße" '雪'
second line""" if argument_check else "Hello"
                assert remote("cat " + b.guest + "/arg-" + agent).decode().strip() == hashlib.sha256(prompt.encode()).hexdigest()
                say(agent, "exact launch argument:", len(prompt.encode()), "UTF-8 bytes")
            except RuntimeError as err:
                failures.append(f"{agent}: {err}")
            finally:
                window.close()
        assert not failures, ", ".join(failures)


def agent_cut(b):
    agent_home(b)
    b.env["A52RT_E1"] = "1"
    with contextlib.ExitStack() as stack:
        link = contextlib.ExitStack()
        stack.callback(link.close)
        peer = link.enter_context(b.link())
        pid = project(peer, b.folder)
        w = Window(b, pid, "agent-cut", "claude")
        stack.callback(w.close)
        w.line("cut-ready", timeout=50)
        ssh_pid = int((b.home / "ssh.pid").read_text())
        assert sp.check_output(["ps", "-p", str(ssh_pid), "-o", "comm="], text=True).strip().endswith("ssh")
        offline = b.home / "offline"
        offline.touch()
        os.kill(ssh_pid, signal.SIGKILL)
        cut = time.monotonic()
        w.tell("lost")
        link.close()
        time.sleep(max(0, 30 - (time.monotonic() - cut)))
        offline.unlink()
        link.enter_context(b.link())
        w.tell("back")
        say("agent transport cut", round((time.monotonic() - cut) * 1000), "ms to snapshot")
        w.line("verified", timeout=110)
        assert w.proc.wait(timeout=10) == 0
        assert remote("cat " + b.guest + "/marked-claude") == b"yes"


def board_case(b):
    def git(*args):
        return sp.check_output(
            ["git", *args],
            env={"PATH": os.defpath, "HOME": str(b.home), "GIT_CONFIG_NOSYSTEM": "1"},
            stderr=sp.PIPE,
            timeout=10,
        )

    seed, checkout = b.home / "seed", b.home / "checkout"
    git("init", "-q", str(seed))
    (seed / "board.md").write_text("# Remote decision\n")
    git("-C", str(seed), "add", "board.md")
    git(
        "-C",
        str(seed),
        "-c",
        "user.name=Bench",
        "-c",
        "user.email=bench@example.invalid",
        "commit",
        "-qm",
        "Record decision.",
    )
    git("clone", "-q", str(seed), str(checkout))
    bundle = b.home / "seed.bundle"
    git("-C", str(seed), "bundle", "create", str(bundle), "HEAD")
    remote("cat > " + b.guest + "/origin.bundle", data=bundle.read_bytes())
    remote("git clone -q " + b.guest + "/origin.bundle " + b.folder)
    origin = "https://example.invalid/" + Path(b.guest).name + ".git"
    git("-C", str(checkout), "remote", "set-url", "origin", origin)
    remote("git -C " + b.folder + " remote set-url origin " + origin)
    assert git("-C", str(checkout), "rev-parse", "HEAD") == remote("git -C " + b.folder + " rev-parse HEAD")
    # A disposable command behind the production shim holds a session token
    # for the CLI and spends no additional provider prompts.
    script = b'#!/bin/sh\ncase "$1" in --version) echo "Claude Code 2.0.0"; exit;; esac\nstty -echo\nprintf "board-worker-%s\\n" ready\nwhile IFS= read -r verb; do\n case "$verb" in show) align52 show board.md --as vm-card;; offline) read go < "$HOME/gate"; align52 note vm-card offline-note > "$HOME/receipt"; echo done > "$HOME/done";; esac\n printf "board-command-%s-%s\\n" "$verb" "$?"\ndone\n'
    cmd = b.guest + "/.local/bin/claude"
    digest = hashlib.sha256(script).hexdigest()
    remote(
        f"cat > {cmd} && test \"$(sha256sum < {cmd} | cut -d' ' -f1)\" = {digest} && chmod 700 {cmd} && mkfifo {b.guest}/gate",
        data=script,
    )
    with contextlib.ExitStack() as stack:
        owner = board.Machine(stack, b.home, "local", CORE, None, checkout)
        link = contextlib.ExitStack()
        stack.callback(link.close)
        b.host = link.enter_context(b.link())
        machines = [owner, b]
        targets = [str(uuid.UUID(int=0)), board.uid()]
        ids = [project(m.host, m.folder) for m in machines]
        mapping = {
            "project": board.uid(),
            "epoch": 1,
            "owner": targets[0],
            "members": [
                {"target": t, "project_id": i, "checkout": m.folder}
                for t, i, m in zip(targets, ids, machines)
            ],
        }
        with board.forwarding(b.exe, machines, mapping):
            tid, stream, _ = shell(b.host, ids[1])
            b.host.put(stream, "claude\n")
            b.host.text(b"board-worker-ready")
            b.host.put(stream, "show\n")
            b.host.text(b"board-command-show-0")
            idx = owner.host.call("pages.list", {"project_id": ids[0]})
            assert next(p for p in idx["pages"] if p["name"] == "vm-card")["maker"]["target"] == targets[1]
            b.host.put(stream, "offline\n")
        link.close()
        remote(
            "timeout 10 sh -c "
            + shlex.quote(
                "echo go > " + b.guest + "/gate; while [ ! -f " + b.guest + "/done ]; do sleep .1; done"
            )
        )
        assert b"Queued board edit" in remote("cat " + b.guest + "/receipt")
        assert not owner.host.call("pages.list", {"project_id": ids[0]})["notes"]
        b.host = link.enter_context(b.link())
        with board.forwarding(b.exe, machines, mapping) as transfer:
            deadline = time.monotonic() + 15
            while not owner.host.call("pages.list", {"project_id": ids[0]})["notes"]:
                assert time.monotonic() < deadline, "offline edit did not replay"
                time.sleep(0.1)
            owner.host.call("sub", {"collections": ["projects"]})
            node_env = dict(
                os.environ,
                HOME=str(b.home),
                TMPDIR=str(b.home),
                PLAYWRIGHT_BROWSERS_PATH=str(Path.home() / "Library/Caches/ms-playwright"),
            )
            cmd = ["node", str(ROOT / "scripts/remote-bench/real-board-window.cjs")]
            with sp.Popen(cmd, env=node_env, stdin=sp.PIPE, stdout=sp.PIPE, bufsize=0) as window:
                try:
                    snapshot = owner.host.call("pages.list", {"project_id": ids[0]})
                    card = next(p for p in snapshot["pages"] if p["name"] == "vm-card")
                    content = owner.host.call(
                        "pages.content",
                        {"project_id": ids[0], "name": "vm-card", "offset": 0, "version": card["version"]},
                    )
                    assert bytes(content["bytes"]) == (checkout / "board.md").read_bytes()
                    window.stdin.write(
                        board.packed(
                            {
                                "mapping": mapping,
                                "index": snapshot,
                                "content": content,
                                "project": owner.host.watch["projects"][ids[0]],
                            }
                        )
                        + b"\n"
                    )
                    for epoch, dest in enumerate([1, 0], 2):
                        assert select.select([window.stdout], [], [], 25)[0]
                        assert window.stdout.readline().strip() == ("MOVE " + targets[dest]).encode(), (
                            "window did not request the transfer"
                        )
                        mapping = transfer(dest)
                        idx = machines[dest].host.call("pages.list", {"project_id": ids[dest]})
                        assert any(p["name"] == "vm-card" for p in idx["pages"])
                        assert sum(n["text"] == "offline-note" for n in idx["notes"]) == 1
                        assert idx["epoch"] == epoch
                        assert mapping["owner"] == targets[dest] and mapping["epoch"] == epoch
                        window.stdin.write(board.packed(mapping) + b"\n")
                        say(
                            "board transferred",
                            epoch,
                            "VM" if dest else "Mac",
                            "one page and one offline note",
                        )
                    assert (
                        window.communicate(timeout=10)[0].strip() == b"BOARD complete"
                        and window.returncode == 0
                    )
                finally:
                    if window.poll() is None:
                        window.kill()
        b.host.call("terminal.stop", {"id": tid})


def chain(b):
    # Reuse an existing small local Alpine image. The run owns only the
    # container. If the tag is absent, pull then remove only our new tag.
    image = "alpine:latest"
    name = Path(b.guest).name + "-alpine"
    present = remote("if docker image inspect alpine:latest >/dev/null 2>&1; then echo yes; fi").strip()
    with contextlib.ExitStack() as cleanup:
        if not present:
            remote("docker pull alpine:latest", limit=60)
            cleanup.callback(remote, "docker image rm alpine:latest")
        assert int(remote("docker image inspect --format '{{.Size}}' alpine:latest")) < 20_000_000
        remote(
            shlex.join(
                [
                    "docker",
                    "run",
                    "--rm",
                    "-d",
                    "--pull",
                    "never",
                    "--network",
                    "none",
                    "--name",
                    name,
                    image,
                    "sleep",
                    "120",
                ]
            )
        )
        cleanup.callback(
            remote, "docker rm -f " + name + " >/dev/null && ! docker inspect " + name + " >/dev/null 2>&1"
        )
        with b.link(container=name) as peer:
            tid, stream, ms = shell(peer, None)
            peer.put(stream, "printf 'alpine:%s\\n' \"$(cat /etc/alpine-release)\"\n")
            peer.put(stream, "printf 'release-%s\\n' complete\n")
            result = peer.text(b"release-complete")
            release = re.search(rb"alpine:([0-9]+(?:\.[0-9]+){2})[\r\n]", result)
            assert release, "The container shell did not report an Alpine version."
            manifest = json.loads((CURRENT / "manifest.json").read_text())
            assert b.upload == manifest["targets"]["x86_64-unknown-linux-musl"]["gzip"]["size"]
            say("chain", b.upload, "bytes", b.ms, "ms to mux; shell", ms, "ms; Alpine", release[1].decode())
            peer.call("terminal.stop", {"id": tid})


@contextlib.contextmanager
def administrative_link(area):
    # One administrative connection covers setup, checksums and teardown. Each
    # product connection continues to negotiate its own SSH transport.
    ctl = str(area / "admin.sock")
    with sp.Popen([SSH[0], "-M", "-S", ctl, "-N", *SSH[1:], "--", ALIAS]) as child:
        try:
            end = time.monotonic() + 15
            while not Path(ctl).is_socket():
                if child.poll() is not None or time.monotonic() >= end:
                    raise RuntimeError("The administrative SSH connection did not open.")
                time.sleep(0.05)
            ADMIN[:] = ["-S", ctl]
            yield
        finally:
            ADMIN.clear()
            try:
                if Path(ctl).is_socket():
                    sp.run(
                        [SSH[0], "-S", ctl, "-O", "exit", *SSH[1:], "--", ALIAS],
                        check=True,
                        stdout=sp.DEVNULL,
                        stderr=sp.DEVNULL,
                        timeout=5,
                    )
            finally:
                if child.poll() is None:
                    child.terminate()
                child.wait(timeout=10)


# Both HOME and /tmp share one kernel accounting limit, including concurrent
# writers and unlinked open files. The namespace lives only for this SSH pipe.
MOUNT_HOME = """
import ctypes, os, pathlib, sys
home = pathlib.Path(sys.argv[1])
libc = ctypes.CDLL(None, use_errno=True)
def mount(source, target, kind, flags, options):
    if libc.mount(source, os.fsencode(target), kind, flags, options):
        raise OSError(ctypes.get_errno(), os.strerror(ctypes.get_errno()))
mount(b"tmpfs", home, b"tmpfs", 0, b"size=384m,nr_inodes=16384,mode=0700")
temp = home / "tmp"
temp.mkdir(mode=0o700)
mount(os.fsencode(temp), "/tmp", None, 4096, None)
print(os.getpid(), flush=True)
sys.stdin.buffer.read(1)
"""


@contextlib.contextmanager
def bounded_home(guest):
    command = shlex.join(["unshare", "--user", "--map-current-user", "--keep-caps",
                          "--mount", "--propagation", "private", "python3", "-c", MOUNT_HOME, guest])
    with sp.Popen([SSH[0], *ADMIN, *SSH[1:], "--", ALIAS, command],
                  stdin=sp.PIPE, stdout=sp.PIPE) as keeper:
        try:
            assert select.select([keeper.stdout], [], [], 10)[0], "Private mount timed out"
            pid = int(keeper.stdout.readline())
            NAMESPACE[:] = ["nsenter", "--target", str(pid), "--user", "--mount", "--preserve-credentials"]
            capacity = int(remote("df -B1 --output=size " + shlex.quote(guest) + " | tail -1"))
            assert capacity == 384 * 1024**2
            say("private HOME and /tmp capacity", capacity, "bytes")
            yield
        finally:
            NAMESPACE.clear()
            keeper.stdin.close()
            keeper.wait(timeout=10)


def cleanup(guest):
    assert re.fullmatch(r"/home/[a-zA-Z0-9_-]+/a52rt-[a-zA-Z0-9]{8}", guest)
    # Either the administrative connection or the endpoint can disappear
    # between setup and teardown. Only retry SSH transport errors. Removal
    # is idempotent and always names this run's validated private path.
    quoted = shlex.quote(guest)
    command = (
        "set -eu; if test -d "
        + quoted
        + "; then "
        + shlex.join(["python3", "-c", CLEAN, guest])
        + "; du -sk "
        + quoted
        + ("; fi" if NAMESPACE else "; rm -r -- " + quoted + "; fi; test ! -e " + quoted)
    )
    for attempt in range(3):
        try:
            usage = remote(command, limit=45)
            break
        except sp.CalledProcessError as error:
            if error.returncode != 255 or attempt == 2:
                raise
            time.sleep(5 * (attempt + 1))
    if NAMESPACE:
        # Keep category totals only. Authentication files and transcripts are never read.
        sizes = remote(shlex.join(["python3", "-c", """import os,sys,collections
totals=collections.Counter()
seen=set()
for folder,dirs,files in os.walk(sys.argv[1]):
    for name in files:
        p=os.path.join(folder,name)
        try:
            st=os.lstat(p)
        except FileNotFoundError:
            continue
        inode=(st.st_dev,st.st_ino)
        if inode in seen: continue
        seen.add(inode)
        rel=os.path.relpath(p,sys.argv[1])
        bins=['.local/share/align52','.local/share/claude','.cache','.claude','.codex','tmp','repo']
        group=next((k for k in bins if rel.startswith(k+'/')),'other')
        if name=='core' or name.split('.')[:1]==['core'] and name[5:].isdigit(): group='possible core dump'
        totals[group]+=st.st_blocks*512
print(dict(totals))""", guest]))
        say("storage categories, allocated bytes", sizes.decode().strip())
    used = int(usage.split()[0]) if usage else 0
    say("private VM home", used, "KiB")
    if not NAMESPACE:
        say("removed private VM home and its cores")
    if used * 1024 >= 500_000_000:
        raise AssertionError("The disposable VM home exceeded the 500 MB budget.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    checks = {
        "rollout": rollout,
        "chain": chain,
        "terminal": terminal,
        "loss": loss,
        "preview": preview,
        "board": board_case,
        "agents": agents,
        "argument-check": lambda b: agents(b, argument_check=True),
        "agent-cut": agent_cut,
        "agent-storage": agent_storage,
        "codex": lambda b: agents(b, ("codex",)),
        "codex-compact": lambda b: agents(b, ("codex",), compact_codex=True),
        "claude": lambda b: agents(b, ("claude",)),
        "login": login,
        "inventory": inventory,
    }
    parser.add_argument("case", choices=checks)
    parser.add_argument("test_binary", type=Path)
    args = parser.parse_args()
    if not re.fullmatch(r"[a-zA-Z0-9][\w.-]*", ALIAS):
        parser.error("Set A52RT_SSH_HOST to the test machine’s SSH alias.")
    real_home = Path.home()
    assert os.environ.get("SSH_AUTH_SOCK")
    with tempfile.TemporaryDirectory(prefix=".vm-", dir=ROOT) as folder, administrative_link(Path(folder)):
        area = Path(folder)
        guest = remote('umask 077; mktemp -d "$HOME/a52rt-XXXXXXXX"').decode().strip()
        assert re.fullmatch(r"/home/[a-zA-Z0-9_-]+/a52rt-[a-zA-Z0-9]{8}", guest)
        limited = args.case in {"argument-check", "agents", "codex", "codex-compact", "claude", "agent-cut", "inventory", "agent-storage"}
        try:
            with bounded_home(guest) if limited else contextlib.nullcontext():
                try:
                    b = Bench(area, guest, args.test_binary.resolve(), real_home)
                    remote("mkdir -p " + shlex.quote(guest + "/repo") + " " + shlex.quote(guest + "/.local/bin"))
                    checks[args.case](b)
                finally:
                    cleanup(guest)
        finally:
            if limited:
                remote("rmdir -- " + shlex.quote(guest) + " && test ! -e " + shlex.quote(guest))
                say("removed private mount and its backing directory")


if __name__ == "__main__":
    for sig in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, lambda *_: sys.exit(1))
    main()
