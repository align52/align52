"""One real fixture terminal, driven exclusively over the mux from the laptop."""
import contextlib
import hashlib
import json
import os
from pathlib import Path
import select
import signal
import shlex
import struct
import subprocess as sp
import sys
import tempfile
import time
import uuid

def uid():
    value = list(str(uuid.uuid4()))
    value[14] = "7"
    return "".join(value)

def packed(value):
    return json.dumps(value, separators=(",", ":")).encode()

def exact(file, count, deadline):
    out = bytearray()
    while len(out) < count:
        if not select.select([file], [], [], max(0, deadline - time.monotonic()))[0]:
            raise TimeoutError("The test peer did not deliver the expected frame.")
        chunk = os.read(file.fileno(), count - len(out))
        if not chunk:
            raise EOFError("The proxy closed before delivering the expected frame.")
        out.extend(chunk)
    return bytes(out)

class Wire:
    def __init__(self, process):
        self.capture = [bytearray(), bytearray()]
        self.p = process
        self.inner = bytearray()
        self.rows = {}
        self.streams = {}
        self.closes = set()
        self.replies = {}
        self.control = []
        self.seq = 0
        self.sent = 0
        self.end = time.monotonic() + 55
        self.welcome = None

    def send(self, channel, kind, payload=b""):
        frame = struct.pack(">IBI", channel, kind, len(payload)) + payload
        self.capture[0].extend(frame)
        self.p.stdin.write(frame)
        self.p.stdin.flush()

    def check_capture(self, *canaries):
        for wire in self.capture:
            # Join each channel as its consumer sees it, even when a value
            # would straddle two outer frames or a credit acknowledgement.
            channels = {}
            offset = 0
            while offset < len(wire):
                channel, kind, size = struct.unpack_from(">IBI", wire, offset)
                offset += 9
                channels.setdefault((channel, kind), bytearray()).extend(wire[offset:offset+size])
                offset += size
            for canary in canaries:
                assert canary not in wire
                assert all(canary not in body for body in channels.values())

    def outer(self, op, **args):
        self.send(0, 5, packed(dict(v=1, op=op, **args)))

    def core(self, kind, payload):
        frame = struct.pack("<IB", 1 + len(payload), kind) + payload
        for pos in range(0, len(frame), 65536):
            self.until(lambda: self.sent < 4)
            self.send(1, 2, frame[pos:pos + 65536])
            self.sent += 1

    def body(self, **args):
        self.core(0, packed(args))

    def put(self, stream, data):
        self.core(1, struct.pack("<I", stream) + data)

    def recv(self):
        header = exact(self.p.stdout, 9, self.end)
        channel, kind, size = struct.unpack(">IBI", header)
        assert size <= 65536
        payload = exact(self.p.stdout, size, self.end)
        self.capture[1].extend(header + payload)
        if channel == 0:
            assert kind == 5
            self.control.append(json.loads(payload))
            return
        assert channel == 1
        if kind == 6:
            assert self.sent > 0
            self.sent -= 1
            return
        assert kind == 2, kind
        self.send(1, 6)
        self.inner.extend(payload)
        while len(self.inner) >= 5:
            n, k = struct.unpack_from("<IB", self.inner)
            if len(self.inner) < 4 + n:
                break
            body = self.inner[5:4+n]
            del self.inner[:4+n]
            if k == 1:
                stream, = struct.unpack_from("<I", body)
                self.streams.setdefault(stream, bytearray()).extend(body[4:])
                continue
            obj = json.loads(body)
            if obj["t"] == "welcome":
                self.welcome = obj
            elif obj["t"] == "reply":
                self.replies[obj["id"]] = obj
            elif obj["t"] == "close":
                self.closes.add(obj["s"])
            elif obj["t"] == "change":
                for change in obj["sets"]:
                    rows = self.rows.setdefault(change["c"], {})
                    for row in change.get("put", []):
                        rows[row["id"]] = row
                    for rid in change.get("del", []):
                        rows.pop(rid, None)

    def until(self, condition):
        while not condition():
            self.recv()

    def control_reply(self, op):
        self.until(lambda: self.control)
        result = self.control.pop(0)
        assert result["op"] == op, result["op"]
        return result

    def attach(self, device, build):
        self.outer("hello", build=build)
        self.machine = self.control_reply("machine")
        self.send(1, 1)
        self.body(t="hello", v=[1, 1], role="host", client="bench", auth=device)
        self.until(lambda: self.welcome)
        assert self.welcome["as"] == "device"
        self.call("remote.bind", link=self.machine["link"])

    def call(self, name, /, refused=False, **args):
        self.seq += 1
        self.body(t="call", id=self.seq, name=name, args=args)
        self.until(lambda: self.seq in self.replies)
        reply = self.replies.pop(self.seq)
        if refused:
            assert "err" in reply, name
            return reply["err"]
        assert "ok" in reply, (name, reply.get("err"))
        return reply["ok"]

    def screen(self, stream, marker):
        try:
            self.until(lambda: marker in self.streams.get(stream, b""))
        except (TimeoutError, EOFError):
            # Diagnostics identify the step without copying terminal contents.
            raise AssertionError("Terminal did not reach " + repr(marker)) from None

@contextlib.contextmanager
def child(cmd, **kw):
    p = sp.Popen(cmd, stdin=sp.PIPE, stdout=sp.PIPE, bufsize=0, **kw)
    try:
        yield p
    finally:
        p.stdin.close()
        try:
            p.wait(timeout=5)
        except sp.TimeoutExpired:
            p.kill()
            p.wait(timeout=5)
        p.stdout.close()

def fixture(run, prefix, env, exe, home, data, release_proxy=None):
    def command(*args):
        return [*prefix, exe, *args]
    @contextlib.contextmanager
    def connect(build, proxy=exe):
        with child([*prefix, proxy, "proxy", "--data", data, "--mux"], env=env) as proc:
            wire = Wire(proc)
            wire.attach(device, build)
            yield wire
            wire.check_capture(launch["name"].encode(), launch["value"].encode())

    device = dict(device=uid(), key=os.urandom(32).hex(), register=dict(name="bench"))
    term, project = uid(), uid()
    folder = home + "/project"
    run(["sh", "-ec", '''
        mkdir -p "$1/project" "$1/picker" "$1/.local/bin"
        for i in $(seq 1 131); do mkdir -p "$1/picker/d$i"; done
        printf 'export PATH="$HOME/.local/bin:$PATH"\n' > "$1/.profile"
        mkfifo "$1/gate" "$1/finished"
        printf ready > "$1/project/ready.txt"
        printf excluded > "$1/outside.txt"
        ln -s "$1/outside.txt" "$1/project/escape"
        printf '#!/bin/sh\nif [ "${S1B_FIXTURE_KEY+x}" ]; then echo fixture-key-present; else echo fixture-key-absent; fi\nif [ -n "${E1_CHILD:-}" ]; then echo "$$" > "$HOME/marked-pid"; echo session-marker-present; fi\ncase " $* " in *" proof-suite "*) for arg do case "$arg" in first|reconnected) exec sh "$HOME/hook-probe" "$arg";; esac; done;; esac\nexec "%s" fixture-agent "$@"\n' "$2" > "$1/.local/bin/fixture"
        chmod 700 "$1/.local/bin/fixture"
    ''', "setup", home, exe])

    before = os.environ.get("A52RT_SID_ONLY_BASELINE") == "1"
    expected = "refused" if before else "accepted"
    if prefix:
        lines = ["set -e"]
        for agent, name in {"claude":"session-start","codex":"session-start","pi":"session-start",
                            "opencode":"ready","agy":"state-ready"}.items():
            payload = json.loads((Path(__file__).parent / "fixtures/agents" / agent / (name+".json")).read_bytes())
            text = shlex.quote(json.dumps(payload, separators=(",",":")))
            invoke = f"printf '%s' {text} | setsid align52 hook {agent}"
            if before:
                lines += [f'if {invoke} > "$HOME/hook-error" 2>&1; then exit 9; fi',
                          'grep -q "ALIGN52_TOKEN is invalid" "$HOME/hook-error"']
            else:
                lines.append(invoke)
            lines.append(f'echo "$1-{agent}-{expected}"')
        run(["sh","-ec",'cat > "$HOME/hook-probe"', "setup"],input=("\n".join(lines)+"\n").encode())

    def hooks(wire, sid, stage):
        wire.put(sid, f"fixture proof-suite {stage}; printf 'proof-{stage}-%s\\n' finished\n".encode())
        wire.screen(sid, f"proof-{stage}-finished".encode())
        for agent in ("claude","codex","pi","opencode","agy"):
            if f"{stage}-{agent}-{expected}".encode() not in wire.streams[sid]:
                indicators = [v for v in (b"not found", b"fixture-key-absent", b"ALIGN52_TOKEN is invalid",
                              b"refused", b"not its", b"no session", b"fixture-agent", b"could not")
                              if v in wire.streams[sid]]
                raise AssertionError(f"{stage} {agent} hook failed ({indicators})")

    with connect("1.0.0") as a:
        core = a.welcome["core"]
        listing = a.call("fs.list", path=home+"/picker")
        assert len(listing["entries"]) == 128
        tail = a.call("fs.list", path=home+"/picker", cursor=listing["next"])
        assert len({e["name"] for e in listing["entries"] + tail["entries"]}) == 131
        assert not tail["next"]
        assert a.call("fs.list")["path"] == home
        # These are data on the already running mux, even at an SSH boundary.
        parent = home + "/project"
        name = "Sam's $(touch marker) `touch marker`; %TEMP% & stuff"
        new_folder = a.call("fs.mkdir", path=parent, name=name)
        assert new_folder == {"path": parent + "/" + name, "name": name}
        assert a.call("fs.list", path=parent)["entries"] == [new_folder]
        conflict = a.call("fs.mkdir", path=parent, name=name, refused=True)
        assert conflict["code"] == "conflict" and conflict["message"] == name + " is already in project"
        for bad in ["..", "no/parents", "bad\nname"]:
            assert a.call("fs.mkdir", path=parent, name=bad, refused=True)["code"] == "invalid"
        a.call("project.add", id=project, folder=folder)
        assert a.call("file.read", refused=True, path=folder+"/escape", credit=64)["code"] == "denied"
        file = a.call("file.read", path=folder+"/ready.txt", credit=64)["stream"]["s"]
        a.until(lambda: file in a.closes)
        assert a.streams[file] == b"ready"
        for bad in (folder + "/missing", folder + "/ready.txt"):
            assert a.call("remote.open", refused=True, path=bad)["code"] == "invalid"
        default_folder = [*prefix, "sh", "-ec", 'cd "$1" && exec "$2" open', "shell", folder, exe]
        with child(default_folder, env=env) as opened:
            msg = a.control_reply("open_folder")
            assert msg["path"] == folder
            a.outer("folder_opened", id=msg["id"])
            assert opened.wait(timeout=5) == 0
        a.call("sub", collections=["sessions","questions","terminals","previews","thoughts"])
        args = dict(id=term, cols=110, rows=30, credit=400000)
        stream = a.call("terminal.open", start=dict(project=project), **args)["s"]
        # Disable echo before sending the fixture commands so the output can
        # only match what the tool printed, never what the host typed.
        a.put(stream, b"stty -echo; printf 'shell-%s\\n' ready\n")
        a.screen(stream, b"shell-ready")
        a.put(stream, b'case "$ALIGN52_TOKEN" in broker-*) echo private-proof;; esac\n')
        a.screen(stream, b"private-proof")
        run(["sh", "-ec", '''
            set -- "$1"/t-* "$1" "$2"
            test -S "$1"
            export ALIGN52_SOCKET="$2/core.sock" ALIGN52_TOKEN="broker-${1##*/t-}"
            if "$3" preview ready.txt > "$HOME/proof-check" 2>&1; then exit 1; fi
            grep -q 'ALIGN52_TOKEN is invalid' "$HOME/proof-check"
        ''', "outside-session", data, exe])
        if before:
            hooks(a, stream, "first")
            a.call("terminal.stop",id=term)
            a.call("core.retire",when="idle")
            return
        if prefix:
            # detached hooks run under the agent, but no longer share its SID
            a.put(stream, b"(setsid align52 preview ready.txt && echo detached-accepted)\n")
            a.screen(stream, b"detached-accepted")
            hooks(a, stream, "first")
        # Open a second terminal with the real laptop-projected command.
        request = launch["request"]
        scoped_id = uid()
        request["args"].update(id=scoped_id)
        request["args"]["start"]["project"] = project
        scoped = a.call(request["name"], **request["args"])["s"]
        a.put(scoped, b"stty -echo; printf 'echo-%s\\n' off\n")
        a.screen(scoped, b"echo-off")
        a.put(scoped, b"fixture exit:0; printf 'agent-%s\\n' ended\n")
        a.screen(scoped, b"agent-ended")
        assert b"ordinary-argument" not in a.streams[scoped]
        assert b"fixture-key-absent" in a.streams[scoped]
        if os.environ.get("A52RT_SPEECH_WINDOW") == "1":
            page = Path(__file__).resolve().parents[2] / "scripts/settings-4-check.cjs"
            typed = sp.run(["node", str(page), "--terminal-input", "container", scoped_id],
                           check=True, stdout=sp.PIPE, timeout=30).stdout
            assert typed == b"retry the payment client"
            a.put(scoped, b"IFS= read -r line; printf 'heard:%s\\n' \"$line\"\n")
            a.put(scoped, typed)
            a.put(scoped, b"\n")
            a.screen(scoped, b"heard:retry the payment client")
        a.call("terminal.stop", id=scoped_id)
        a.until(lambda: a.rows["terminals"][scoped_id]["state"] != "running")
        a.call("put", c="projects", id=project, patch={"isolate":"never"})
        a.call("put", c="prefs", id="hold", patch=0)
        known = set(a.rows["terminals"])
        thought = uid()
        managed = launch["managed"]
        # Capture travels on the established mux. No hop interprets its text as a command.
        witness = uuid.uuid4().hex
        prompt = """--'quoted' "$HOME" 雪
Grüße """ + witness + "a" * 20000
        managed["args"].update(id=thought, project_id=project, source="sheet", text=prompt)
        marker = uuid.uuid4().hex
        a.call("remote.agent_capture", capture=managed["args"], commands=[
            dict(agent="fixture", command=f"E1_CHILD={marker} fixture print:ordinary-argument wait", omitted=False)])
        def managed_terminal():
            for session in a.rows["sessions"].values():
                if session.get("error"):
                    reason = session["error"]
                    assert launch["value"] not in reason and launch["name"] not in reason
                    raise AssertionError(reason)
            return next((key for key in a.rows["terminals"] if key not in known), None)
        a.until(managed_terminal)
        mid = managed_terminal()
        assert a.rows["terminals"][mid]["argv"][-1] == "[prompt]"
        assert all(prompt not in arg for arg in a.rows["terminals"][mid]["argv"])
        assert a.rows["thoughts"][thought]["text"] == prompt
        ms = a.call("terminal.open", id=mid, cols=110, rows=30, credit=400000)["s"]
        a.screen(ms, b"ordinary-argument")
        a.screen(ms, b"session-marker-present")
        assert b"fixture-key-absent" in a.streams[ms]
        if prefix:
            # Inspect only this disposable container. The private pattern enters
            # over stdin and stays out of argv, files and diagnostic output.
            run(["sh","-ec", '''
                IFS= read -r marker
                IFS= read -r witness
                pid=$(cat "$HOME/marked-pid")
                matches() { printf '%s\\n' "$marker" | grep -Fq -f - "$1" 2>/dev/null; }
                matches "/proc/$pid/environ"
                has_prompt() { printf '%s\\n' "$witness" | grep -Fq -f - "$1" 2>/dev/null; }
                has_prompt "/proc/$pid/cmdline"
                for file in /proc/[0-9]*/cmdline; do
                    test "$file" = "/proc/$pid/cmdline" && continue
                    if has_prompt "$file"; then exit 3; fi
                done
                for file in /proc/[0-9]*/cmdline /proc/[0-9]*/environ; do
                    test "$file" = "/proc/$pid/environ" && continue
                    if matches "$file"; then exit 1; fi
                done
                find "$1" "$2" -type f > "$HOME/inspect-files"
                while IFS= read -r file; do
                    if matches "$file"; then exit 2; fi
                    # The remote SQLite store keeps thought history. All
                    # other files, including core logs, must omit the prompt.
                    case "$file" in "$1/core.db"|"$1/core.db-wal"|"$1/core.db-shm") continue;; esac
                    if has_prompt "$file"; then exit 4; fi
                done < "$HOME/inspect-files"
            ''', "audit", data, folder], input=(marker+"\n"+witness+"\n").encode())
            assert marker.encode() not in a.capture[1]
        a.call("terminal.stop", id=mid)
        a.until(lambda: a.rows["terminals"][mid]["state"] != "running")
        a.put(stream, b'align52 preview ready.txt\n')
        a.until(lambda: a.rows.get("previews"))
        assert a.call("remote.key_input", refused=True, link=a.machine["link"], input="unknown",credit=100)["code"] == "denied"
        # The actual dictation entry point sends its WAV on this grant alone.
        a.call("put",c="prefs",id="speech_by",patch=dict(server="https://unused.invalid",model="speech"))
        a.call("sub",collections=["questions","sessions","terminals","dictations"])
        rec=uid()
        a.call("remote.key_grant",link=a.machine["link"],grant=str(uuid.uuid4()),usage="speech_transcription")
        microphone=a.call("dictation.start",id=rec,target={"kind":"text"},local=False)["stream"]["s"]
        pcm=struct.pack("<h",8000)*4800
        a.put(microphone,pcm)
        a.call("dictation.finish",id=rec)
        req=a.control_reply("key_request")
        assert req["usage"]=="speech_transcription"
        key_args=dict(link=a.machine["link"],input=req["input"],credit=65536)
        with connect("1.0.0") as other:
            for link in (a.machine["link"], other.machine["link"]):
                for call in ("remote.key_input","remote.key_output"):
                    assert other.call(call, refused=True, link=link, input=req["input"], credit=1024)["code"] == "denied"
        src=a.call("remote.key_input",**key_args)["s"]
        a.until(lambda:src in a.closes)
        assert a.streams[src].startswith(b"RIFF") and a.streams[src][44:]==pcm
        dest=a.call("remote.key_output",**key_args)["s"]
        a.put(dest,b"The fixture spoke.")
        a.body(t="close", s=dest, why="done")
        a.outer("key_result",id=req["id"],result="")
        a.until(lambda:a.rows["dictations"][rec]["phase"]=="heard")
        assert a.rows["dictations"][rec]["text"]=="The fixture spoke."

        with connect("99.0.0", release_proxy or exe) as b:
            if release_proxy:
                assert a.welcome["build"].startswith("0.0.1+")
                assert b.machine["build"] != b.welcome["build"] == a.welcome["build"]
            ambiguous = sp.run(command("open", folder), env=env, capture_output=True, timeout=10)
            assert ambiguous.returncode and b"Several laptops" in ambiguous.stderr
            assert b.welcome["core"] == core and b.call("core.status")["terminals"] == 1
        # This process is already in the terminal session. The FIFO releases it
        # only after the parent has observed a disconnected laptop.
        a.put(stream, b'(read go < "$HOME/gate"; align52 event activity offline; event=$?; '
                       b'align52 open "$HOME/project" > "$HOME/folder-status" 2>&1; '
                       b'echo "$event $?" > "$HOME/finished") &\n')
        a.put(stream, b"fixture event:ready event:turn_started:bench ask:Continue? wait 'usage:{\"agent\":\"fixture\",\"plan\":\"bench\",\"unit\":\"tokens\",\"used\":23}' exit:0\n")
        a.until(lambda: any(q["state"]=="open" for q in a.rows.get("questions",{}).values()))
        qid = next(q["id"] for q in a.rows["questions"].values() if q["state"]=="open")
        assert any(s["adopted"] for s in a.rows["sessions"].values())
        if not prefix:
            a.p.kill()
            a.p.wait(timeout=5)
    # An unconnected shell asks the resident core and gets a plain failure.
    lost=sp.run(command("open", folder), env=env, capture_output=True, timeout=10)
    assert lost.returncode and b"laptop" in lost.stderr, lost.returncode
    run(["sh", "-ec", '''
        echo go > "$1/gate"
        read event opened < "$1/finished"
        test "$event" -eq 0
        test "$opened" -ne 0
        grep -qi "laptop" "$1/folder-status"
    ''', "offline", home])
    with connect("4.0.0") as c:
        assert c.welcome["core"] == core
        c.call("sub",collections=["questions","terminals","sessions"])
        assert c.rows["questions"][qid]["state"]=="answered"
        assert c.rows["terminals"][term]["state"]=="running"
        stream=c.call("terminal.open", **args)["s"]
        c.put(stream,b"go\n")
        c.screen(stream,b"read:go")
        c.screen(stream,b"usage accepted:23")
        if prefix:
            hooks(c, stream, "reconnected")
        assert any(u["used"]==23 and u["plan"]=="bench" for u in c.call("agents.usage"))
        c.call("core.retire", when="idle")
        assert c.call("core.status")["terminals"]==1
        c.call("terminal.stop", id=term)

def resume_after_upgrade(run, prefix, older, newer, home):
    data = home + "/upgrade"
    device = dict(device=uid(), key=os.urandom(32).hex(), register=dict(name="upgrade bench"))
    arriving = dict(device=uid(), key=os.urandom(32).hex(), register=dict(name="newer laptop"))
    handle = str(uuid.uuid4())
    payload = json.dumps(dict(session_id=handle,hook_event_name="SessionStart",source="startup"))
    script = ("#!/bin/sh\n" +
        """case "$1" in --version) echo "2.1.1 (Claude Code)"; exit;; auth) echo '{"loggedIn":true}'; exit;; esac\n""" +
        "printf '%s' " + shlex.quote(payload) + " | setsid align52 hook claude || exit 4\n" +
        'case " $* " in *" --resume "*) echo resumed-hook-accepted;; *) echo first-hook-accepted;; esac\n' +
        "printf '\\n❯ \\n'\n" +
        'IFS= read -r done\n').encode()
    file = home + "/.local/bin/claude"
    run(["sh","-ec",'cat > "$1"; test "$(sha256sum < "$1" | cut -d" " -f1)" = "$2"; chmod 700 "$1"',
         "setup",file,hashlib.sha256(script).hexdigest()],input=script)
    project, terminal = uid(), uid()
    with child([*prefix,older,"proxy","--data",data,"--mux"]) as proc:
        w = Wire(proc)
        w.attach(device,"0.0.1")
        old_build = w.welcome["build"]
        w.call("sub",collections=["sessions","terminals"])
        w.call("project.add",id=project,folder=home+"/project")
        stream=w.call("terminal.open",id=terminal,start={"project":project},cols=100,rows=30,credit=100000)["s"]
        w.put(stream,b"claude\n")
        w.screen(stream,b"first-hook-accepted")
        w.until(lambda:any(s.get("resume")==handle for s in w.rows["sessions"].values()))
        session=next(s["id"] for s in w.rows["sessions"].values() if s.get("resume")==handle)
        w.put(stream,b"done\n")
        w.until(lambda:session not in w.rows["sessions"] or w.rows["sessions"][session]["state"]=="ended")
        w.call("terminal.stop",id=terminal)
        w.until(lambda:w.rows["terminals"].get(terminal,{}).get("state")!="running")
    # A second laptop arrives with the newer proxy. It sees the old, idle
    # service, requests retirement, then starts the replacement on reconnect.
    with child([*prefix,newer,"proxy","--data",data,"--mux"]) as proc:
        w = Wire(proc)
        w.attach(arriving,"99.0.0")
        assert w.welcome["build"] == old_build and w.machine["build"] != old_build
        assert w.call("core.status")["terminals"] == 0
        w.call("core.retire",when="idle")
    run(["timeout","15","sh","-ec",'while test -S "$1/core.sock"; do sleep 0.1; done',"retired",data])
    with child([*prefix,newer,"proxy","--data",data,"--mux"]) as proc:
        w = Wire(proc)
        w.attach(arriving,"99.0.0")
        assert w.welcome["build"] != old_build
        w.call("sub",collections=["sessions","terminals"])
        term=w.call("session.resume",id=session)
        sid=w.call("terminal.open",id=term,cols=100,rows=30,credit=100000)["s"]
        w.screen(sid,b"resumed-hook-accepted")
        w.until(lambda:w.rows["sessions"].get(session,{}).get("state") in ("idle","working"))
        assert w.rows["sessions"][session]["resume"] == handle
        assert w.rows["sessions"][session]["terminal_id"] == term
        w.call("terminal.stop",id=term)
        w.call("core.retire",when="idle")
    print("Newer core resumed the same Claude session and accepted its detached hook.",flush=True)


def older_proxy_joins_newer_service(prefix, production, older, data):
    device = dict(device=uid(), key=os.urandom(32).hex(), register=dict(name="bench"))
    with child([*prefix, production, "proxy", "--data", data, "--mux"]) as first:
        newer = Wire(first)
        newer.attach(device, "99.0.0")
        with child([*prefix, older, "proxy", "--data", data, "--mux"]) as second:
            arriving = Wire(second)
            arriving.attach(device, "0.0.1")
            assert arriving.machine["build"].startswith("0.0.1+")
            assert arriving.welcome["build"] == newer.machine["build"]
            assert arriving.welcome["core"] == newer.welcome["core"]
        assert newer.call("core.status")["terminals"] == 0
        newer.call("core.retire", when="idle")


def suite():
    global launch
    launch = json.load(sys.stdin)
    if len(sys.argv)==2:
        # The Rust wrapper owns a native fixture binary. The ready pipe and
        # process handle guarantee cleanup even if a protocol assertion fails.
        exe=os.path.abspath(sys.argv[1])
        with tempfile.TemporaryDirectory(prefix="r1-",dir="/private/tmp") as home:
            data=home+"/d"
            env=dict(os.environ, HOME=home, SHELL="/bin/sh", ALIGN52_DATA=data, ALIGN52_REMOTE_SERVICE="1")
            with child([exe,"serve","--data",data],env=env) as service:
                assert exact(service.stdout,6,time.monotonic()+15)==b"ready\n"
                try:
                    fixture(lambda cmd: sp.run(cmd,env=env,check=True,timeout=15),[],env,exe,home,data)
                    assert service.wait(timeout=10)==0
                finally:
                    if service.poll() is None: service.send_signal(signal.SIGTERM)
        return
    artifacts=Path(os.environ["A52RT_FIXTURE_ARTIFACTS"])
    manifest=json.loads((artifacts/"manifest.json").read_text())
    for distro in ("ALPINE","DEBIAN"):
        box=os.environ["A52RT_"+distro]
        home="/home/r1-bench"
        data=home+"/data"
        prefix=["docker","exec","-i","-e","HOME="+home,"-e","SHELL=/bin/sh","-e","ALIGN52_DATA="+data,box]
        def run(cmd, **kw):
            return sp.run(prefix+cmd, check=True,timeout=30,**kw)
        arch=run(["uname","-m"],capture_output=True,text=True).stdout.strip()
        info=manifest["targets"][arch+"-unknown-linux-musl"]["binary"]
        source=artifacts/info["file"]
        assert hashlib.sha256(source.read_bytes()).hexdigest()==info["sha256"]
        exe="/opt/r1-fixture/align52"
        run(["mkdir","-p","/opt/r1-fixture",home])
        sp.run(["docker","cp",str(source),box+":"+exe],check=True,timeout=30)
        assert run(["sha256sum",exe],capture_output=True,text=True).stdout.split()[0]==info["sha256"]
        production = "/opt/" + info["file"]
        fixture(run,prefix,None,exe,home,data,production)
        if os.environ.get("A52RT_SID_ONLY_BASELINE") == "1":
            print(distro.lower()+" refused every detached provider hook on the SID-only build", flush=True)
            continue
        resume_after_upgrade(run, prefix, exe, production, home)
        older_proxy_joins_newer_service(prefix, production, exe, home+"/newer")
        print(distro.lower()+" reconnected, answered the fixture and verified its usage",flush=True)

if __name__=="__main__":
    suite()
