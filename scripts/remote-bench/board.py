"""Headless shared-board proof. Run with native fixture path and optionally --containers DIR."""

import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import queue
import re
import secrets
import select
import shutil
import signal
import socket
import struct
import subprocess as sp
import tempfile
import threading
import time
import uuid

from fixture_environment import clear_session

clear_session()

ROOT = Path(__file__).resolve().parents[2]
LIMIT = 25


def uid():
    value = list(str(uuid.uuid4()))
    value[14] = "7"
    return "".join(value)


def packed(value):
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode()


def exact(file, size):
    out = bytearray()
    while len(out) < size:
        part = file.read(size - len(out))
        if not part:
            raise EOFError()
        out.extend(part)
    return bytes(out)


# One authenticated host socket. The callback which answers a reverse call never blocks its reader.
class Peer:
    def __init__(self, reader, writer, auth, role="host"):
        self.reader, self.writer = reader, writer
        self.lock = threading.Lock()
        self.pending = {}
        self.seq = 0
        self.reverse = queue.Queue()
        self.output = queue.Queue()
        self.watch = {}
        self.session_ended = queue.Queue()
        self.send(
            dict(
                t="hello",
                v=[1, 1],
                role=role,
                client="board bench",
                auth=auth,
                abilities=["host.board_forward"] if role == "host" else [],
            )
        )
        k, msg = self.frame()
        assert k == 0 and json.loads(msg)["as"] == "device"
        self.thread = threading.Thread(target=self.read, daemon=True)
        self.thread.start()

    def frame(self):
        n, k = struct.unpack("<IB", exact(self.reader, 5))
        assert 1 <= n <= 1024 * 1024 + 1
        return k, exact(self.reader, n - 1)

    def send(self, value, kind=0):
        raw = packed(value) if kind == 0 else value
        with self.lock:
            self.writer.write(struct.pack("<IB", 1 + len(raw), kind) + raw)
            self.writer.flush()

    def read(self):
        try:
            while True:
                k, msg = self.frame()
                if k == 1:
                    self.output.put(msg[4:])
                    continue
                v = json.loads(msg)
                if v["t"] == "reply":
                    self.pending[v["id"]].put(v)
                elif v["t"] == "call":
                    self.reverse.put(v)
                elif v["t"] == "change":
                    for change in v["sets"]:
                        rows = self.watch.setdefault(change["c"], {})
                        if change["c"] == "sessions":
                            for removed in change.get("del", []):
                                self.session_ended.put(removed)
                        for row in change.get("put", []):
                            rows[row["id"]] = row
                            if change["c"] == "sessions" and row["state"] == "ended":
                                self.session_ended.put(row["id"])
        except (EOFError, OSError, ValueError):
            for wait in list(self.pending.values()):
                wait.put({"err": {"code": "gone", "message": "The connection ended."}})

    def start(self, name, args):
        self.seq += 1
        wait = queue.Queue()
        self.pending[self.seq] = wait
        self.send(dict(t="call", id=self.seq, name=name, args=args))
        return wait

    def call(self, name, args=None, error=None):
        answer = self.start(name, args or {}).get(timeout=LIMIT)
        if error:
            assert answer.get("err", {}).get("code") == error, (name, answer)
            return answer["err"]
        assert "ok" in answer, (name, answer.get("err"))
        return answer["ok"]

    def text(self, marker):
        end = time.monotonic() + LIMIT
        data = b""
        while marker not in data:
            remaining = end - time.monotonic()
            if remaining <= 0:
                raise AssertionError(("terminal did not reach", marker))
            try:
                data += self.output.get(timeout=remaining)
            except queue.Empty:
                raise AssertionError(("terminal did not reach", marker)) from None
        return data

    def put(self, stream, text):
        self.send(struct.pack("<I", stream) + text.encode(), 1)

    def forward(self, owner, origin, *, lost=False):
        request = self.reverse.get(timeout=LIMIT)
        assert request["name"] == "host.board_forward"
        f = request["args"]
        result = owner.call("remote.board_apply", dict(origin_target=origin, **f))
        if not lost:
            self.send(
                dict(
                    t="reply", id=request["id"], ok=dict(state="applied", result=result)
                )
            )
        return f, result


RELAY = """
import os,select,socket,sys
s=socket.socket(socket.AF_UNIX)
s.connect(sys.argv[1])
while True:
    for fd in select.select([0,s],[],[],60)[0]:
        data=os.read(0,65536) if fd==0 else s.recv(65536)
        if not data: sys.exit()
        if fd==0: s.sendall(data)
        else:
            sys.stdout.buffer.write(data)
            sys.stdout.buffer.flush()
"""


class Machine:
    def __init__(self, stack, area, name, native, artifacts, shared):
        self.stack, self.area, self.name = stack, area, name
        self.device = dict(
            device=uid(), key=secrets.token_hex(32), register=dict(name="bench")
        )
        self.home = area / name
        self.home.mkdir(mode=0o700)
        self.project_root = shared
        self.local = artifacts is None
        self.prefix = []
        if self.local:
            self.exe = str(native)
            self.guest = str(self.home)
            self.folder = str(shared)
        else:
            tag = "a52rt-r5-" + uuid.uuid4().hex[:12]

            def remove():
                sp.run(
                    ["docker", "rm", "-f", tag],
                    stdout=sp.DEVNULL,
                    stderr=sp.DEVNULL,
                    timeout=30,
                )

            stack.callback(remove)
            sp.run(
                [
                    "docker",
                    "run",
                    "--pull",
                    "never",
                    "--rm",
                    "-d",
                    "--name",
                    tag,
                    "--network",
                    "none",
                    "--mount",
                    f"type=bind,src={self.home},dst=/home/bench",
                    "--mount",
                    f"type=bind,src={shared},dst=/work",
                    "rust:bookworm",
                    "sleep",
                    "300",
                ],
                check=True,
                stdout=sp.DEVNULL,
                timeout=60,
            )
            (self.home / ".profile").write_text('export PATH="$HOME/.local/bin:$PATH"\n')
            self.guest = "/home/bench"
            self.folder = "/work"
            self.prefix = [
                "docker",
                "exec",
                "-i",
                "-e",
                "HOME=" + self.guest,
                "-e",
                "ALIGN52_REMOTE_SERVICE=1",
                "-e",
                "SHELL=/bin/sh",
                tag,
            ]
            arch = sp.check_output(
                self.prefix + ["uname", "-m"], text=True, timeout=15
            ).strip()
            binary = json.loads((artifacts / "manifest.json").read_text())["targets"][
                arch + "-unknown-linux-musl"
            ]["binary"]
            self.exe = "/opt/align52"
            src = artifacts / binary["file"]
            assert hashlib.sha256(src.read_bytes()).hexdigest() == binary["sha256"]
            sp.run(
                ["docker", "cp", str(src), tag + ":" + self.exe], check=True, timeout=30
            )
            assert (
                sp.check_output(
                    self.prefix + ["sha256sum", self.exe], text=True, timeout=15
                ).split()[0]
                == binary["sha256"]
            )
        self.data = self.guest + "/d" if self.local else "/var/lib/r5"
        self.env = dict(
            HOME=self.guest,
            PATH=os.defpath,
            SHELL="/bin/sh",
            ALIGN52_DATA=self.data,
            ALIGN52_REMOTE_SERVICE="1",
            TMPDIR=str(self.home),
        )
        self.boot()

    def boot(self):
        self.proc = sp.Popen(
            self.prefix + [self.exe, "serve", "--data", self.data],
            env=self.env if self.local else None,
            stdin=sp.DEVNULL,
            stdout=sp.PIPE,
            stderr=sp.PIPE,
        )
        self.stack.callback(self.stop, self.proc)
        assert (
            select.select([self.proc.stdout], [], [], LIMIT)[0]
            and self.proc.stdout.readline() == b"ready\n"
        ), (
            "core startup",
            self.name,
            self.proc.stderr.read(512) if self.proc.poll() is not None else "timeout",
        )
        self.host = self.connect()

    def stop(self, proc):
        if proc.poll() is None:
            if self.local:
                proc.terminate()
            else:
                sp.run(
                    self.prefix + ["pkill", "-TERM", "-x", "align52"],
                    timeout=10,
                    check=False,
                )
            try:
                proc.wait(timeout=10)
            except sp.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=10)
        proc.stdout.close()

    def open_stream(self, lifetime=None):
        lifetime = lifetime or self.stack
        sock = self.data + "/core.sock"
        if self.local:
            s = socket.socket(socket.AF_UNIX)
            s.connect(sock)
            r = s.makefile("rb", buffering=0)
            w = s.makefile("wb", buffering=0)

            def close():
                with contextlib.suppress(OSError):
                    s.shutdown(socket.SHUT_RDWR)
                r.close()
                w.close()
                s.close()

            lifetime.callback(close)
        else:
            p = sp.Popen(
                self.prefix + ["python3", "-c", RELAY, sock],
                stdin=sp.PIPE,
                stdout=sp.PIPE,
            )

            def close():
                p.stdin.close()
                try:
                    p.wait(timeout=5)
                except sp.TimeoutExpired:
                    p.kill()
                    p.wait(timeout=5)
                p.stdout.close()

            lifetime.callback(close)
            r, w = p.stdout, p.stdin
        return r, w

    def connect(self, role="host", lifetime=None):
        return Peer(*self.open_stream(lifetime), self.device, role)


def run(native, containers, pair, host_tests):
    (ROOT / "build").mkdir(exist_ok=True)
    with (
        # Leave room for the remote terminal's session socket in macOS sockaddr_un.
        tempfile.TemporaryDirectory(prefix=".r5-", dir=ROOT) as tmp,
        contextlib.ExitStack() as stack,
    ):
        area = Path(tmp)
        shared = area / "mount"
        shared.mkdir()
        sp.run(
            ["git", "init", "-q", str(shared)],
            check=True,
            timeout=10,
            env=dict(HOME=str(area), PATH=os.defpath, GIT_CONFIG_NOSYSTEM="1"),
        )
        (shared / "source.rs").write_text("fn sample() {}\n")
        (shared / "board.md").write_text("# A decision\n" + "x" * 50000)
        separate = area / "independent"
        shutil.copytree(shared, separate)
        machines = [
            Machine(
                stack,
                area,
                str(i),
                native,
                None if i == 0 else containers,
                separate if i == 2 else shared,
            )
            for i in range(2 if pair else 3)
        ]
        owner, runner = machines[:2]
        third = None if pair else machines[2]
        ids = [uid() for _ in machines]
        if third:
            ids[2] = ids[0]  # The independent checkout and the owner have equal project IDs.
        targets = [str(uuid.UUID(int=0)), uid(), uid()]
        members = [
            dict(target=t, project_id=i, checkout=m.folder)
            for m, t, i in zip(machines, targets, ids)
        ]
        board = dict(project=uid(), epoch=1, owner=targets[0], members=members)

        def bind(i):
            return dict(
                project_id=ids[i],
                owner_project_id=ids[targets.index(board["owner"])],
                member_target=targets[i],
                **board,
            )

        for i, m in enumerate(machines):
            assert (
                m.host.call("project.add", dict(id=ids[i], folder=m.folder)) == ids[i]
            )
            m.host.call("remote.project_bind", bind(i))
        page = runner.connect("page")
        page.call("remote.project_bind", bind(1), error="denied")
        a = dict(role="session", session=uid(), terminal=uid(), agent="codex")

        def forward(name, args, **overrides):
            f = dict(
                project=board["project"],
                epoch=1,
                request=uid(),
                origin_target=targets[1],
                member_project_id=ids[1],
                actor=a,
                upload_group=uid(),
                name=name,
                args=args,
            )
            f.update(overrides)
            return f

        for name in (
            "input",
            "key.set",
            "remote.project_bind",
            "pages.give",
            "pages.cell",
            "settings.project",
        ):
            owner.host.call("remote.board_apply", forward(name, {}), error="denied")
        owner.host.call(
            "remote.board_apply",
            forward("pages.list", dict(project_id=ids[0])),
            error="denied",
        )
        owner.host.call(
            "remote.board_apply", forward("pages.list", {}, epoch=2), error="denied"
        )
        group = uid()
        body = (shared / "board.md").read_bytes()

        def chunks():
            for offset in range(0, len(body), 49152):
                owner.host.call(
                    "remote.board_apply",
                    forward(
                        "pages.upload",
                        dict(
                            name="board.md",
                            bytes=list(body[offset : offset + 49152]),
                            offset=offset,
                        ),
                        upload_group=group,
                    ),
                )

        chunks()
        show = forward(
            "pages.edit",
            dict(
                edit=dict(
                    kind="show",
                    name="decision",
                    files=["board.md"],
                    threads=[],
                    anchors=["source.rs:sample"],
                    pieces=[],
                )
            ),
            upload_group=group,
        )
        written = owner.host.call("remote.board_apply", show)
        assert "Showed" in written
        first = owner.host.call("pages.list", dict(project_id=ids[0]))
        assert first["project"] == board["project"] and first["epoch"] == 1
        assert first["pages"][0]["maker"]["session"] == a["session"]
        assert first["pages"][0]["maker"]["target"] == targets[1]
        assert first["pages"][0]["anchors"][0]["target"] == targets[1]
        # Restart the non-owner without restoring its host link. Both can see
        # the same inode, but an offline runner must not open the owner's index.
        local_index = shared / ".align52/project/pages/index.json"
        baseline = local_index.read_bytes()
        runner.stop(runner.proc)
        runner.boot()
        offline = dict(project_id=ids[1], _board_request=uid(), _board_group=uid())
        assert (
            "Board unavailable."
            in runner.host.call("pages.list", offline, error="gone")["message"]
        )
        assert local_index.read_bytes() == baseline
        runner.host.call("remote.project_bind", bind(1))
        owner.stop(owner.proc)
        owner.boot()
        owner.host.call("remote.project_bind", bind(0))
        chunks()
        assert owner.host.call("remote.board_apply", show) == written
        assert (
            owner.host.call("pages.list", dict(project_id=ids[0]))["version"]
            == first["version"]
        )
        ledger = shared / ".align52/project/board-requests" / targets[1] / board["project"] / "usage.json"
        charged = ledger.read_text() if ledger.is_file() else "0"
        ledger.write_text(str(128 * 1024 * 1024))
        chunks()
        assert owner.host.call("remote.board_apply", show) == written
        chunks()
        another = dict(show, request=uid(), args={"edit": dict(show["args"]["edit"], name="quota-proof")})
        refused = owner.host.call("remote.board_apply", another, error="conflict")
        assert "128 MiB board storage quota" in refused["message"]
        assert local_index.read_bytes() == baseline
        assert int(charged) >= len(body)
        ledger.write_text(charged)
        chunks()
        bad = json.loads(json.dumps(show))
        bad["args"]["edit"]["name"] = "other"
        owner.host.call("remote.board_apply", bad, error="conflict")
        # A waiting subscription is an end-state barrier, with independent origins and actor visibility.
        waiting = [
            owner.host.start(
                "remote.board_apply",
                forward(
                    "pages.list",
                    dict(since=first["version"]),
                    origin_target=targets[i],
                    member_project_id=ids[i],
                ),
            )
            for i in range(1, len(machines))
        ]
        owner.host.call(
            "remote.board_apply",
            forward("pages.edit", dict(edit=dict(kind="built", name="decision"))),
        )
        for w in waiting:
            i = w.get(timeout=LIMIT)["ok"]
            assert i["pages"][0]["state"] == "truth" and i["epoch"] == 1
        for verb, extra in [
            ("note", dict(target="decision", text="A note")),
            ("still_true", dict(name="decision")),
        ]:
            owner.host.call(
                "remote.board_apply",
                forward("pages.edit", dict(edit=dict(kind=verb, **extra))),
            )
        idx = owner.host.call("remote.board_apply", forward("pages.list", {}))
        version = idx["pages"][0]["version"]
        assert (
            bytes(
                owner.host.call(
                    "remote.board_apply",
                    forward(
                        "pages.content",
                        dict(name="decision", offset=0, version=version),
                    ),
                )["bytes"]
            )
            == body[:49152]
        )
        owner.host.call(
            "remote.board_apply",
            forward("pages.anchor_notes", dict(name="decision", version=version)),
        )
        journal = owner.host.call(
            "remote.board_apply", forward("pages.record", {}, actor=dict(role="device"))
        )["lines"]
        assert sum(row["action"] == "showed" for row in journal) == 1
        if third:
            test_routes(owner, runner, third, ids, targets, board, forward)
        else:
            wait = runner.host.start(
                "settings.project",
                dict(
                    project_id=ids[1],
                    set=dict(agents_md=True, board_level="remind"),
                    _board_request=uid(),
                    _board_group=uid(),
                ),
            )
            runner.host.forward(owner.host, targets[1])
            assert wait.get(timeout=LIMIT)["ok"]["board_level"] == "remind"
        test_session(owner, runner, targets[1], ids[1], bind(1))
        if pair:
            print("Two-core CLI and lost-reply replay passed.")
            return
        if host_tests:
            test_host_forward(host_tests, machines, board)
            for i, machine in enumerate(machines):
                machine.host.call("remote.project_bind", bind(i))
        test_transfer(machines, ids, targets, board, bind)
        if host_tests:
            test_host_transfer(area, host_tests, machines, targets, ids, board)
        print(
            "Three core bindings, role and membership checks, attributed uploads, lost-reply replay, subscriptions and transfer passed."
        )


def test_reorder(owner, runner, ids, targets, board, forward):
    names = {"calculation", "notebook"}
    owner_args = dict(project_id=ids[0])

    def order():
        rows = owner.host.call("pages.list", owner_args)["pages"]
        cards = [p for p in rows if p["name"] in names]
        assert len(cards) == 2
        return [p["name"] for p in sorted(cards, key=lambda p: (-(p.get("rank") or p["time"]), p["name"]))]

    original = order()
    wanted = original[::-1]
    edit = dict(kind="order", names=wanted)
    owner.host.call("remote.board_apply", forward("pages.edit", dict(edit=edit)), error="denied")
    ledger = owner.project_root / ".align52/project/board-requests" / targets[1] / board["project"] / "usage.json"
    initial_charge = int(ledger.read_text())
    # Restart without rebinding the laptop: the runner remembers its membership
    # and has a view of the same files, but only its private outbox may change.
    runner.stop(runner.proc)
    runner.boot()
    request = uid()
    args = dict(project_id=ids[1], edit=edit, _board_request=request, _board_group=uid(), _board_approval=[0])
    assert runner.host.call("pages.edit", args) == dict(state="queued", request=request)
    assert order() == original and int(ledger.read_text()) == initial_charge

    runner.stop(runner.proc)
    runner.boot()
    binding = dict(project_id=ids[1], member_target=targets[1], owner_project_id=ids[0], **board)
    runner.host.call("remote.project_bind", binding)
    replayed, _ = runner.host.forward(owner.host, targets[1], lost=True)
    assert replayed["request"] == request and replayed["args"]["edit"] == edit
    assert order() == wanted
    charged = ledger.read_text()
    assert int(charged) > initial_charge
    runner.stop(runner.proc)
    runner.boot()
    runner.host.call("remote.project_bind", binding)
    again, _ = runner.host.forward(owner.host, targets[1])
    assert again == replayed and ledger.read_text() == charged
    pending = dict(project=board["project"], project_id=ids[1], epoch=1, settle=True)
    assert runner.host.call("remote.board_pending", pending) == []

    # Reverse the actual order at a full quota. The owner must refuse before
    # changing a rank, and the runner must keep the conflict for the person.
    ledger.write_text(str(128 * 1024 * 1024))
    request = uid()
    wait = runner.host.start("pages.edit", dict(args, edit=dict(kind="order", names=original),
                                              _board_request=request, _board_group=uid()))
    trial = runner.host.reverse.get(timeout=LIMIT)
    refusal = owner.host.call("remote.board_apply", dict(origin_target=targets[1], **trial["args"]), error="conflict")
    assert "128 MiB board storage quota" in refusal["message"]
    runner.host.send(dict(t="reply", id=trial["id"], err=refusal))
    assert wait.get(timeout=LIMIT)["err"] == refusal
    assert order() == wanted
    assert runner.host.call("remote.board_pending", pending) == [dict(request=request, conflict=refusal["message"])]
    assert runner.host.call("remote.board_pending", dict(pending, discard=request)) == []
    ledger.write_text(charged)
    print("Device reorder queued offline, replayed once at the owner and refused at the member quota.", flush=True)


def test_routes(owner, runner, third, ids, targets, board, forward):
    def window(name, args):
        q = dict(args, project_id=ids[1])
        wait = runner.host.start(
            name, dict(q, _board_request=uid(), _board_group=uid())
        )
        _, result = runner.host.forward(owner.host, targets[1])
        reply = wait.get(timeout=LIMIT)
        assert "ok" in reply, (name, reply)
        return reply["ok"]

    options = window("settings.project", {})
    options.update(board_level="remind", agents_md=True, dev_command="echo runner")
    assert window("settings.project", {"set": options})["dev_command"] == "echo runner"
    owned = owner.host.call("settings.project", dict(project_id=ids[0]))
    assert (
        owned["board_level"] == "remind" and owned.get("dev_command") != "echo runner"
    )

    def put_page(name, filename, data):
        group = uid()
        send = lambda n, a: owner.host.call(
            "remote.board_apply", forward(n, a, upload_group=group)
        )
        send("pages.upload", dict(name=filename, offset=0, bytes=list(data)))
        send(
            "pages.edit",
            dict(
                edit=dict(
                    kind="show",
                    name=name,
                    files=[filename],
                    threads=[],
                    anchors=[],
                    pieces=[],
                )
            ),
        )
        return next(p for p in window("pages.list", {})["pages"] if p["name"] == name)[
            "version"
        ]

    def cell(name, version, action, number=None):
        return window(
            "pages.cell", dict(name=name, version=version, cell=number, action=action)
        )

    py = put_page("calculation", "calc.py", b"print(6 * 7)")
    running = cell("calculation", py, dict(kind="run"))
    for _ in range(12):
        if running["state"] != "running":
            break
        running = cell(
            "calculation",
            py,
            dict(kind="watch", run=running["run"], after=running["sequence"]),
        )
    assert (
        running["state"] == "finished"
        and "42" in cell("calculation", py, dict(kind="read"))["text"]
    )
    cell("calculation", py, dict(kind="stop", run=running["run"]))
    notebook = put_page(
        "notebook",
        "book.ipynb",
        packed(
            dict(
                metadata={},
                cells=[dict(cell_type="code", source=["print(7)"], outputs=[])],
            )
        ),
    )
    test_reorder(owner, runner, ids, targets, board, forward)
    cell("notebook", notebook, dict(kind="run_notebook", view="bench"), 0)
    cell("notebook", notebook, dict(kind="close_notebook", view="bench"), 0)
    jsx = put_page(
        "preview", "view.jsx", b"export default function App(){ return <p>Hi</p>; }"
    )
    assert (
        cell("preview", jsx, dict(kind="save_preview", markup="<p>Hi</p>"))["text"]
        == "<p>Hi</p>"
    )
    row = next(
        row
        for row in window("pages.record", {})["lines"]
        if row["thing"] == "preview" and row["action"] == "showed"
    )
    assert window("pages.take_back", dict(record=row["id"]))["at"] == "preview"
    assert all(p["name"] != "preview" for p in window("pages.list", {})["pages"])

    def sample(m, i):
        return m.host.call(
            "remote.board_anchor",
            dict(
                project=board["project"],
                project_id=ids[i],
                epoch=1,
                checkout=m.folder,
                anchors=["source.rs:sample"],
            ),
        )[0]

    baseline = sample(runner, 1)
    (third.project_root / "source.rs").write_text("fn sample() { 123; }")
    assert sample(third, 2)["symbol"] != baseline["symbol"]
    assert sample(runner, 1) == baseline
    runner.host.call(
        "remote.board_anchor",
        dict(
            project=board["project"],
            project_id=ids[1],
            epoch=1,
            checkout="/other",
            anchors=["source.rs"],
        ),
        error="denied",
    )
    print(
        "Routed settings, journal undo, cell actions and checkout-specific anchor validation passed.",
        flush=True,
    )


def test_session(owner, runner, target, project, binding):
    # A real shim adopts this fixture in the registered checkout. Its child receives
    # only the peer-bound terminal broker reference. All seven commands use their normal CLI.
    path = runner.home / ".local/bin/fixture"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        """#!/bin/sh
stty -echo
align52 event ready || exit 1
printf 'board-agent-%s\\n' ready
while IFS= read -r verb; do
 case "$verb" in
 show) align52 show board.md --as session-page --describes source.rs:sample ;;
 read) align52 read session-page ;;
 chosen) align52 chosen session-page "Use this option" ;;
 built) align52 built session-page ;;
 note) align52 note session-page 'Session note' ;;
 bin) align52 bin session-page ;;
 still) align52 still-true session-page ;;
 probe) align52 fixture-agent "board-project:FORBIDDEN_PROJECT" ;;
 inferred) align52 show board.md --as inferred ;;
 finish) align52 built inferred ;;
 begin|end|writes) align52 fixture-agent "board-hook:$verb" ;;
 decision) printf 'received-card-command\\n'; continue ;;
 quit) exit ;;
 *) continue ;;
 esac
 printf 'verb-%s-%s\\n' "$verb" "$?"
done
""".replace("FORBIDDEN_PROJECT", uid())
    )
    path.chmod(0o700)
    term = uid()
    runner.host.call("sub", dict(collections=["sessions", "terminals"]))
    opened = runner.host.call(
        "terminal.open",
        dict(id=term, start=dict(project=project), cols=100, rows=30, credit=524288),
    )
    stream = opened["s"]
    runner.host.put(stream, "fixture\n")
    runner.host.text(b"board-agent-ready")
    session = next(
        r for r in runner.host.watch["sessions"].values() if r["terminal_id"] == term
    )
    runner.host.put(stream, "probe\n")
    assert b"Another project was refused." in runner.host.text(b"verb-probe-0")
    selected = owner.host.call(
        "pages.list", dict(project_id=binding["owner_project_id"])
    )
    card = next(p for p in selected["pages"] if p["name"] == "decision")
    give = dict(
        project_id=binding["owner_project_id"],
        session_id=session["id"],
        target=target,
        text="decision",
        page="decision",
        version=card["version"],
        bracketed=False,
    )
    envelope = dict(
        project=binding["project"],
        epoch=1,
        request=uid(),
        origin_target=binding["owner"],
        member_project_id=binding["owner_project_id"],
        actor=dict(role="device"),
        upload_group=uid(),
        name="pages.give",
        args=give,
    )
    invalid = dict(envelope, args=dict(give, version="obsolete"))
    owner.host.call("remote.board_apply", invalid, error="conflict")
    owner.host.call("remote.board_apply", envelope)
    give["project_id"] = project
    runner.host.call(
        "remote.board_give", dict(project=binding["project"], epoch=1, give=give)
    )
    runner.host.text(b"received-card-command")
    runner.host.call(
        "remote.board_give",
        dict(project=binding["project"], epoch=1, give=dict(give, session_id=uid())),
        error="gone",
    )
    for verb, count in [
        ("show", 3),
        ("read", 4),
        ("chosen", 1),
        ("built", 1),
        ("still", 1),
        ("note", 1),
    ]:
        runner.host.put(stream, verb + "\n")
        print("Checking session " + verb, flush=True)
        for _ in range(count):
            f, _ = runner.host.forward(owner.host, target)
            assert (
                f["actor"]["session"] == session["id"]
                and f["member_project_id"] == project
            )
        runner.host.text(("verb-" + verb + "-0").encode())
        if verb == "chosen":
            index = owner.host.call("pages.list", dict(project_id=binding["owner_project_id"]))
            assert next(p for p in index["pages"] if p["name"] == "session-page")["state"] == "chosen"
    runner.host.put(stream, "begin\n")
    runner.host.forward(owner.host, target)
    runner.host.text(b"verb-begin-0")
    runner.host.put(stream, "inferred\n")
    for _ in range(3):
        runner.host.forward(owner.host, target)
    runner.host.text(b"verb-inferred-0")
    (runner.project_root / "inferred.rs").write_text("fn fresh() {}\n")
    runner.host.put(stream, "writes\n")
    runner.host.forward(owner.host, target)
    runner.host.text(b"verb-writes-0")
    runner.host.put(stream, "finish\n")
    runner.host.forward(owner.host, target)
    runner.host.text(b"verb-finish-0")
    cards = owner.host.call("pages.list", dict(project_id=binding["owner_project_id"]))[
        "pages"
    ]
    inferred = next(p for p in cards if p["name"] == "inferred")
    assert any(
        a["path"] == "inferred.rs"
        and a["target"] == target
        and a["project_id"] == project
        for a in inferred["anchors"]
    )
    (runner.project_root / "source.rs").write_text("fn sample() { let changed = 1; }\n")
    runner.host.put(stream, "end\n")
    hook, result = runner.host.forward(owner.host, target)
    assert any(s["anchor"] == "source.rs:sample" for s in hook["samples"])
    runner.host.text(b"verb-end-0")
    assert "session-page" in result["context"]
    local_project = {"project_id": binding["owner_project_id"]}
    index = owner.host.call("pages.list", local_project)
    observed = next(p for p in index["pages"] if p["name"] == "session-page")
    assert not observed["described_files_changed"]
    assert observed["anchor_watch"][0].get("changed") is None
    notes = owner.host.call(
        "pages.anchor_notes",
        dict(local_project, name="session-page", version=observed["version"]),
    )
    assert any("unavailable" in note for note in notes)
    runner.host.put(stream, "note\n")
    req = runner.host.reverse.get(timeout=LIMIT)
    f = req["args"]
    written = owner.host.call("remote.board_apply", dict(origin_target=target, **f))
    runner.host.send(
        dict(
            t="reply",
            id=req["id"],
            err={"code": "gone", "message": "The board’s machine is away."},
        )
    )
    output = runner.host.text(b"verb-note-0")
    assert b"Queued board edit" in output and f["request"].encode() in output
    if receipt := os.environ.get("A52RT_QUEUED_RECEIPT"):
        match = re.search(rb"Queued board edit [0-9a-f-]{36}\.", output)
        assert match, "The session did not print the complete receipt."
        Path(receipt).write_bytes(match[0])
    runner.host.put(stream, "read\n")
    read = runner.host.reverse.get(timeout=LIMIT)
    runner.host.send(
        dict(
            t="reply",
            id=read["id"],
            err={"code": "gone", "message": "The board’s machine is away."},
        )
    )
    assert "machine is away" in runner.host.text(b"verb-read-1").decode(
        errors="replace"
    )
    runner.host.put(stream, "show\n")
    retry = runner.host.reverse.get(timeout=LIMIT)
    assert retry["args"] == f
    runner.host.send(
        dict(
            t="reply",
            id=retry["id"],
            err={"code": "gone", "message": "The board’s machine is away."},
        )
    )
    assert b"Queued board edit" in runner.host.text(b"verb-show-0")
    pending_args = dict(
        project=binding["project"], project_id=project, epoch=1, settle=True
    )
    pending = runner.host.call("remote.board_pending", pending_args)
    assert len(pending) == 2 and pending[0]["request"] == f["request"]
    runner.host.put(stream, "bin\n")
    request = runner.host.reverse.get(timeout=LIMIT)
    runner.host.send(
        dict(
            t="reply",
            id=request["id"],
            err={"code": "gone", "message": "The board’s machine is away."},
        )
    )
    runner.host.text(b"verb-bin-1")
    runner.host.put(stream, "bin\n")
    runner.host.forward(owner.host, target)
    runner.host.text(b"verb-bin-0")
    # Replay the pending write after the originating session, runner process and RPC link end.
    runner.host.call("terminal.stop", dict(id=term))
    runner.stop(runner.proc)
    runner.boot()
    runner.host.call("remote.project_bind", binding)
    again, result = runner.host.forward(owner.host, target)
    assert again == f and result == written
    for offset in (0, 49152):
        upload, _ = runner.host.forward(owner.host, target)
        assert upload["name"] == "pages.upload" and upload["args"]["offset"] == offset
    edit, _ = runner.host.forward(owner.host, target)
    assert edit["request"] == pending[1]["request"]
    notes = owner.host.call("pages.list", dict(project_id=binding["owner_project_id"]))[
        "notes"
    ]
    existing_note = next(n for n in notes if n["maker"].get("session") == session["id"])
    # A conflict is durable and blocks the next group until explicit discard.
    assert (
        runner.host.call(
            "remote.board_pending",
            dict(project=binding["project"], project_id=project, epoch=1, settle=True),
        )
        == []
    )
    request_id = uid()
    with_error = runner.host.start(
        "pages.edit",
        dict(
            project_id=project,
            edit=dict(
                kind="save_note",
                id=existing_note["id"],
                version="wrong",
                text="old bytes",
            ),
            _board_request=request_id,
            _board_group=uid(),
            _board_approval=[0],
        ),
    )
    trial = runner.host.reverse.get(timeout=LIMIT)
    rejection = owner.host.start(
        "remote.board_apply", dict(origin_target=target, **trial["args"])
    ).get(timeout=LIMIT)["err"]
    assert rejection["code"] == "conflict"
    runner.host.send(dict(t="reply", id=trial["id"], err=rejection))
    assert with_error.get(timeout=LIMIT)["err"]["code"] == rejection["code"]
    runner.stop(runner.proc)
    runner.boot()
    runner.host.call("remote.project_bind", binding)
    pending = runner.host.call("remote.board_pending", pending_args)
    assert pending == [dict(request=request_id, conflict=rejection["message"])]
    assert (
        runner.host.call("remote.board_pending", dict(pending_args, discard=request_id))
        == []
    )
    print(
        "Session show/read/chosen/built/note/bin/still-true, 48 KiB chunks, queued CLI receipt and runner restart passed.",
        flush=True,
    )


def test_transfer(machines, ids, targets, board, bind):
    owner, _, dest = machines
    move = dict(
        project=board["project"],
        transfer=uid(),
        epoch=1,
        **{"from": targets[0], "to": targets[2]},
    )

    def step(m, op, **args):
        return m.host.call("remote.board_transfer", dict(**move, step=op, **args))

    def restart():
        for i, m in enumerate(machines):
            m.stop(m.proc)
            m.boot()
            m.host.call("remote.project_bind", bind(i))

    for k in (1, 2, 0):
        step(machines[k], "freeze")
        restart()
    level = step(owner, "level")
    step(dest, "set_level", level=level)
    restart()
    files = step(owner, "manifest", after=None)
    assert files and all(
        f["path"].split("/")[0] in ("pages", "record", "board-requests") for f in files
    )
    for f in files:
        for at in range(0, max(f["bytes"], 1), 49152):
            data = step(owner, "read", file=f, offset=at)
            step(dest, "write", file=f, offset=at, bytes=data)
            if f == files[0] and at == 0:
                restart()
                step(dest, "write", file=f, offset=at, bytes=data)
    restart()
    digest = hashlib.sha256(
        packed(
            [dict(path=f["path"], digest=f["digest"], bytes=f["bytes"]) for f in files]
        )
    ).hexdigest()
    step(dest, "verify", digest=digest)
    restart()
    step(dest, "install", digest=digest)
    restart()
    step(dest, "install", digest=digest)
    for i, m in enumerate(machines):
        step(m, "publish")
        restart()
    board["owner"] = targets[2]
    board["epoch"] = 2
    for m in [machines[0], machines[1], dest]:
        step(m, "release")
        restart()
    index = dest.host.call("pages.list", dict(project_id=ids[2]))
    assert (
        dest.host.call("settings.project", dict(project_id=ids[2]))["board_level"]
        == level
    )
    assert (
        index["epoch"] == 2
        and next(p for p in index["pages"] if p["name"] == "decision")["state"]
        == "truth"
    )
    machines[0].host.call(
        "pages.edit",
        dict(project_id=ids[0], edit=dict(kind="built", name="decision")),
        error="denied",
    )


def relay(sock, source, sink, watches):
    frames = bytearray()
    # Either peer may close first while the host changes generations.
    with contextlib.suppress(OSError, ValueError):
        while True:
            ready = select.select([sock, source], [], [], 135)[0]
            if not ready:
                return
            for reader in ready:
                data = sock.recv(65536) if reader is sock else os.read(source.fileno(), 65536)
                if not data:
                    return
                if reader is sock:
                    sink.write(data)
                    sink.flush()
                    frames.extend(data)
                    while len(frames) >= 5:
                        size, kind = struct.unpack_from("<IB", frames)
                        if len(frames) < 4 + size:
                            break
                        if kind == 0:
                            call = json.loads(frames[5:4 + size])
                            if call.get("name") == "remote.board_apply" and call["args"]["args"].get("since"):
                                watches.put(call["args"]["upload_group"])
                        del frames[:4 + size]
                else:
                    sock.sendall(data)


@contextlib.contextmanager
def forwarding(executable, machines, board):
    """The Rust host owns both directions of each real socket after its authenticated welcome."""
    with tempfile.TemporaryDirectory(prefix="a52rt-links-") as tmp, contextlib.ExitStack() as stack:
        data = Path(tmp)
        (data / "project-environments.json").write_bytes(packed(dict(v=1, projects=[board])))

        def listen(name):
            sock = stack.enter_context(socket.socket(socket.AF_UNIX))
            sock.bind(str(data / name))
            sock.listen(1)
            sock.settimeout(LIMIT)
            return sock

        watches = queue.Queue()
        servers = [listen(str(i)) for i in range(len(machines))]
        control = listen("control")
        cmd = [str(executable), "--ignored", "--exact", "targets::boards::tests::forward_on_bench_cores"]
        with sp.Popen(cmd, env=dict(HOME=tmp, PATH=os.defpath, A52RT_BOARD_DATA=tmp),
                      stdout=sp.PIPE, stderr=sp.STDOUT) as driver:
            try:
                for machine, server in zip(machines, servers):
                    sock, _ = server.accept()
                    stack.enter_context(sock)
                    source, sink = machine.open_stream()
                    hello = packed(dict(t="hello", v=[1, 1], role="host", client="host bench", auth=machine.device,
                                        abilities=["host.board_forward"]))
                    sink.write(struct.pack("<IB", 1 + len(hello), 0) + hello)
                    sink.flush()
                    n, kind = struct.unpack("<IB", exact(source, 5))
                    assert kind == 0 and json.loads(exact(source, n - 1))["as"] == "device"

                    threading.Thread(target=relay, args=(sock, source, sink, watches), daemon=True).start()

                signal_socket, _ = control.accept()
                with signal_socket:
                    signal_socket.settimeout(LIMIT)
                    assert signal_socket.recv(1) == b"R"

                    def transfer(position):
                        signal_socket.sendall(bytes([position]))
                        assert signal_socket.recv(1) == b"T"
                        return json.loads((data / "project-environments.json").read_bytes())["projects"][0]

                    def mark(origin, subscription, name, args):
                        body = packed([origin, subscription, name, args])
                        signal_socket.sendall(b"M" + struct.pack("<I", len(body)) + body)
                        with signal_socket.makefile("rb", buffering=0) as reader:
                            n, kind = struct.unpack("<IB", exact(reader, 5))
                            assert kind == 0
                            return json.loads(exact(reader, n - 1))["args"]

                    transfer.mark = mark
                    transfer.watches = watches
                    yield transfer
                    signal_socket.sendall(b"D")
                output = driver.communicate(timeout=LIMIT)[0]
                assert driver.returncode == 0 and b"1 passed" in output, output
            finally:
                if driver.poll() is None:
                    driver.kill()


def test_lifecycle(native, executable, quiet):
    with tempfile.TemporaryDirectory(prefix=".r5-", dir=ROOT) as tmp, contextlib.ExitStack() as stack:
        area = Path(tmp)
        machines, members = [], []
        for i, folder in enumerate(["tapped", "tapped-test"]):
            root = area / folder
            root.mkdir()
            (root / "board.md").write_text("# A decision")
            machine = Machine(stack, area, str(i), native, None, root)
            project = machine.host.call("project.add", dict(id=uid(), folder=str(root)))
            machines.append(machine)
            members.append(dict(target=uid() if i else str(uuid.UUID(int=0)), project_id=project, checkout=str(root)))
        owner, runner = machines
        local, remote = members
        board = dict(project=uid(), epoch=1, owner=local["target"], members=members)
        path = runner.home / ".local/bin/fixture"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("#!/bin/sh\nstty -echo\nalign52 event ready && align52 show board.md --as decision && "
                        "printf 'session-ready\\n'\nread verb\n")
        path.chmod(0o700)
        runner.host.call("sub", dict(collections=["sessions", "terminals"]))
        with forwarding(executable, machines, board) as host:
            page = runner.connect("page")
            tab = uid()

            def marked(method="pages.list", **args):
                return host.mark(remote["target"], tab, method, dict(project_id=remote["project_id"], **args))

            term = uid()
            stream = runner.host.call("terminal.open", dict(id=term, start=dict(project=remote["project_id"]),
                                      cols=80, rows=24, credit=524288))["s"]
            runner.host.put(stream, "fixture\n")
            runner.host.text(b"session-ready")
            sessions = list(runner.host.watch["sessions"].values())
            assert len(sessions) == 1 and sessions[0]["terminal_id"] == term
            first = page.call("pages.list", marked())
            assert [p["name"] for p in first["pages"]] == ["decision"]
            held = page.start("pages.list", marked(since=first["version"]))
            assert host.watches.get(timeout=LIMIT) == tab
            runner.host.call("terminal.stop", dict(id=term))
            assert runner.host.session_ended.get(timeout=LIMIT) == sessions[0]["id"]
            print("One fixture session ended, page still connected.", flush=True)
            # Exercise the real renewal, not a sampled elapsed time. The
            # answers and page index should both renew without a file change.
            answer_args = dict(name="decision", version=first["pages"][0]["version"])
            answer = page.call("pages.answer_read", marked("pages.answer_read", **answer_args))
            answer_wait = page.start("pages.answer_read",
                                     marked("pages.answer_read", since=answer["version"], **answer_args))
            assert host.watches.get(timeout=LIMIT) == tab
            if quiet:
                renewed = held.get(timeout=135)
                assert renewed.get("ok") == first, renewed
                assert answer_wait.get(timeout=LIMIT).get("ok") == answer
                print("Quiet board and answer both renewed unchanged.", flush=True)
                held = page.start("pages.list", marked(since=first["version"]))
                assert host.watches.get(timeout=LIMIT) == tab
            # Reverse the order. The original page remains subscribed while
            # another session starts, opens a tab and outlives that tab.
            path.write_text("#!/bin/sh\nstty -echo\nalign52 event ready && printf 'another-ready\\n'\nread verb\n")
            term = uid()
            stream = runner.host.call("terminal.open", dict(id=term, start=dict(project=remote["project_id"]),
                                      cols=80, rows=24, credit=524288))["s"]
            runner.host.put(stream, "fixture\n")
            runner.host.text(b"another-ready")
            active = [s for s in runner.host.watch["sessions"].values() if s["terminal_id"] == term]
            assert len(active) == 1
            lifetime = stack.enter_context(contextlib.ExitStack())
            second = runner.connect("page", lifetime)
            other = uid()
            project = dict(project_id=remote["project_id"])
            second_args = host.mark(remote["target"], other, "pages.list", project)
            another = second.call("pages.list", second_args)
            assert another == first, (first,another)
            other_wait = second.start("pages.list", host.mark(remote["target"], other, "pages.list",
                                                              dict(project, since=first["version"])))
            assert host.watches.get(timeout=LIMIT) == other
            # Replacing a tab's watch releases just its own old call.
            assert second.call("pages.list", host.mark(remote["target"], other, "pages.list", project)) == first
            assert other_wait.get(timeout=LIMIT)["err"]["message"] == "A new page index replaced this one."
            lifetime.close()
            second.thread.join(timeout=LIMIT)
            assert not second.thread.is_alive()
            runner.host.call("terminal.stop", dict(id=term))
            assert runner.host.session_ended.get(timeout=LIMIT) == active[0]["id"]
            edit = dict(kind="save_note", text="First", place=None, on=None, id=None, version=None)
            page.call("pages.edit", marked("pages.edit", edit=edit))
            changed = held.get(timeout=LIMIT)
            assert "ok" in changed, changed
            assert [n["text"] for n in changed["ok"]["notes"]] == ["First"]
            assert changed["ok"]["pages"] == first["pages"]
            assert changed["ok"]["version"] != first["version"]

            def disks():
                return [{str(f.relative_to(m.project_root)): f.read_bytes()
                         for f in m.project_root.rglob("*") if f.is_file()} for m in machines]

            before = disks()
            for peer, member in [(page, remote), (owner.connect("page"), local)]:
                subscription = uid()
                args = dict(project_id=member["project_id"])
                def reload(**extra):
                    return host.mark(member["target"], subscription, "pages.list", dict(args, **extra))
                assert peer.call("pages.list", reload())["version"] == changed["ok"]["version"]
                peer.call("pages.list", reload(cursor=dict(version="stale", after="decision")), error="conflict")
                assert peer.call("pages.list", reload())["pages"] == first["pages"]
                assert disks() == before
            print("Two sessions, two tabs, one wake, one replacement, six reload reads, zero changed files.", flush=True)

        # The same page after a link replacement, then a new page after a
        # service restart. The host primes the saved binding before sub.
        for restart, text in [(False, "Reconnected"), (True, "Restarted")]:
            if restart:
                runner.stop(runner.proc)
                runner.boot()
                page = runner.connect("page")
                tab = uid()
            with forwarding(executable, machines, board) as host:
                snapshot = page.call("pages.list", marked())
                assert len(snapshot["notes"]) == (2 if restart else 1)
                page.call("pages.edit", marked("pages.edit", edit=dict(edit, text=text)))
                updated = page.call("pages.list", marked())
                assert len(updated["notes"]) == len(snapshot["notes"]) + 1
                assert updated["pages"] == first["pages"]
                if restart:
                    queued = [marked("pages.edit", edit=dict(edit, text=body))
                              for body in ["Queued first", "Queued second"]]
        print("Reconnect and restart each read and added one note.", flush=True)

        def bind(peer, member):
            peer.call("remote.project_bind", dict(project_id=member["project_id"],
                      owner_project_id=local["project_id"], member_target=member["target"], **board))

        # Withhold the owner's reply across a rebind. Replaying a committed
        # request must read its receipt, then apply only the next FIFO group.
        owner.stop(owner.proc)
        bind(runner.host, remote)
        requests = [q["_board_request"] for q in queued]
        for request, args in zip(requests, queued):
            pending = page.start("pages.edit", args)
            attempt = runner.host.reverse.get(timeout=LIMIT)
            assert attempt["args"]["request"] == requests[0]
            runner.host.send(dict(t="reply", id=attempt["id"],
                             err=dict(code="gone", message="Board unavailable.")))
            assert pending.get(timeout=LIMIT)["ok"] == dict(state="queued", request=request)
        args = dict(project=board["project"], project_id=remote["project_id"], epoch=1, settle=True)
        assert [p["request"] for p in runner.host.call("remote.board_pending", args)] == requests
        runner.stop(runner.proc)
        runner.boot()
        owner.boot()
        bind(owner.host, local)
        bind(runner.host, remote)
        sent, receipt = runner.host.forward(owner.host, remote["target"], lost=True)
        assert sent["request"] == requests[0]
        replacement = runner.connect()
        bind(replacement, remote)
        repeated, recovered = replacement.forward(owner.host, remote["target"])
        assert repeated == sent and recovered == receipt
        last, _ = replacement.forward(owner.host, remote["target"])
        assert last["request"] == requests[1]
        assert replacement.call("remote.board_pending", args) == []
        final = owner.host.call("pages.list", dict(project_id=local["project_id"]))
        assert sorted(n["text"] for n in final["notes"]) == sorted([
            "First", "Reconnected", "Restarted", "Queued first", "Queued second"])
        assert final["pages"] == first["pages"]
        print("Two queued, one lost reply, one new host link, five unique notes, zero pending.", flush=True)


def test_host_forward(executable, machines, board):
    with forwarding(executable, machines, board):
        owner, runner = machines[:2]
        watcher = owner.connect("page")
        project = dict(project_id=board["members"][0]["project_id"])
        snapshot = watcher.call("pages.list", project)
        updated = watcher.start("pages.list", dict(project, since=snapshot["version"]))
        script = runner.home / ".local/bin/fixture"
        script.write_text("#!/bin/sh\nstty -echo\nprintf 'joined-agent-ready\\n'\n"
                          "IFS= read -r verb && align52 show board.md --as joined-card && printf 'joined-show-ok\\n'\n")
        script.chmod(0o700)
        term = uid()
        stream = runner.host.call("terminal.open", dict(id=term, start=dict(project=board["members"][1]["project_id"]),
                                    cols=80, rows=24, credit=524288))["s"]
        runner.host.put(stream, "fixture\n")
        runner.host.text(b"joined-agent-ready")
        runner.host.put(stream, "show\n")
        runner.host.text(b"joined-show-ok")
        assert any(p["name"] == "joined-card" for p in updated.get(timeout=LIMIT)["ok"]["pages"])
        journal = watcher.call("pages.record", project)["lines"]
        assert sum(row["action"] == "showed" and row["thing"] == "joined-card" and row.get("terminal") == term for row in journal) == 1
    print("Runner CLI reached the Rust laptop forwarder, owner, and a second page-role subscription.", flush=True)


def test_host_transfer(area, executable, machines, targets, ids, board):
    """Run the production laptop coordinator. Drop one real reply at each durable boundary."""
    data = area / "laptop"
    data.mkdir(mode=0o700)
    mapping = data / "project-environments.json"
    mapping.write_bytes(packed(dict(v=1, projects=[board])))
    seen = set()
    with socket.socket() as server:
        server.bind(("127.0.0.1", 0))
        server.listen(1)
        server.settimeout(LIMIT)
        env = dict(
            HOME=str(data),
            PATH=os.defpath,
            A52RT_BOARD_DATA=str(data),
            A52RT_BOARD_PORT=str(server.getsockname()[1]),
        )
        command = [
            str(executable),
            "--ignored",
            "--exact",
            "targets::boards::tests::recover_transfer_on_bench_cores",
        ]
        with sp.Popen(command, env=env, stdout=sp.PIPE, stderr=sp.STDOUT) as driver:
            try:
                client, _ = server.accept()
                with client, client.makefile("rwb") as channel:
                    client.settimeout(LIMIT)
                    for line in channel:
                        call = json.loads(line)
                        machine = machines[targets.index(call["target"])]
                        result = machine.host.call(call["name"], call["args"])
                        step = call["args"].get("step")
                        # Restart the laptop after the receiving core applied the request,
                        # before the coordinator got its acknowledgement or saved its next phase.
                        checkpoint = (call["target"], step)
                        if step and checkpoint not in seen:
                            seen.add(checkpoint)
                            result = {"error": "lost fixture reply"}
                        else:
                            result = {"result": result}
                        channel.write(packed(result) + b"\n")
                        channel.flush()
                output = driver.communicate(timeout=LIMIT)[0].decode()
                assert driver.returncode == 0 and "1 passed" in output, output
            finally:
                if driver.poll() is None:
                    driver.kill()
    assert {s for _, s in seen} == {
        "freeze",
        "level",
        "set_level",
        "manifest",
        "read",
        "write",
        "verify",
        "install",
        "publish",
        "release",
    }
    final = json.loads(mapping.read_bytes())
    assert (
        final["projects"][0]["owner"] == targets[0]
        and final["projects"][0]["epoch"] == 3
    )
    assert not final.get("transfers")
    assert machines[0].host.call("pages.list", dict(project_id=ids[0]))["epoch"] == 3
    print(
        "Production laptop coordinator recovered at every transfer step on three cores.",
        flush=True,
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("native", type=Path)
    parser.add_argument("--containers", type=Path)
    parser.add_argument("--pair", action="store_true")
    parser.add_argument("--host-tests", type=Path)
    parser.add_argument("--lifecycle", action="store_true")
    parser.add_argument("--quiet-renewal", action="store_true")
    opts = parser.parse_args()

    def expired(_signal, _frame):
        raise TimeoutError("The shared-board bench exceeded its deadline.")

    signal.signal(signal.SIGALRM, expired)
    signal.alarm(300)
    if opts.lifecycle:
        test_lifecycle(opts.native.resolve(), opts.host_tests.resolve(), opts.quiet_renewal)
        raise SystemExit
    run(
        opts.native.resolve(),
        opts.containers,
        opts.pair,
        opts.host_tests.resolve() if opts.host_tests else None,
    )
