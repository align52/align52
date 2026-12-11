"""Exercise the actual StatusNotifierItem and its D-Bus menu in an isolated Linux display.

Pass the fixture host and the core built with fixtures. Xvfb, Openbox and the
session bus all run under a temporary home. Run as an unprivileged account.
"""
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import queue
import subprocess
import sys
import tempfile
import traceback
import threading
import time

import dbus
import dbus.service
from dbus.mainloop.glib import DBusGMainLoop
from gi.repository import GLib

WATCHER = "org.kde.StatusNotifierWatcher"
ITEM = "org.kde.StatusNotifierItem"
MENU = "com.canonical.dbusmenu"
PROPS = "org.freedesktop.DBus.Properties"


class Panel(dbus.service.Object):
    """A fixture panel registers the real indicator exported by Align52."""

    def __init__(self, bus):
        self.items = queue.Queue()
        self.name = dbus.service.BusName(WATCHER, bus)
        super().__init__(self.name, "/StatusNotifierWatcher")

    @dbus.service.method(WATCHER, in_signature="s", sender_keyword="sender")
    def RegisterStatusNotifierItem(self, item, sender):
        self.items.put((sender, str(item)) if item.startswith("/") else (item, "/StatusNotifierItem"))

    @dbus.service.method(PROPS, in_signature="ss", out_signature="v")
    def Get(self, interface, key):
        return {"IsStatusNotifierHostRegistered": dbus.Boolean(True), "ProtocolVersion": dbus.Int32(0),
                "RegisteredStatusNotifierItems": dbus.Array([], signature="s")}[key]


def run(panel, host, core, tmp):
    bus = dbus.SessionBus(private=True)
    bus.set_exit_on_disconnect(False)
    folder = tmp / "Tea card"
    programs = tmp / "bin"
    folder.mkdir()
    programs.mkdir()
    for name in ("fixture", "fixture-agent"):
        (programs / name).symlink_to(core)
    (folder / "clock.steps").write_text("event:ready\nevent:turn_started\nask:Which cue starts the timer?\nevent:turn_finished:Cue checked\n")
    env = dict(os.environ, HOME=str(tmp), ALIGN52_DATA=str(tmp/"data"), ALIGN52_DEBUG="1",
               ALIGN52_PASSIVE="1", ALIGN52_PICK=str(folder), ALIGN52_CORE_EXE=str(core),
               ALIGN52_CORE_BUILD="status-fixture", PATH=str(programs)+":"+os.environ["PATH"])
    app = subprocess.Popen([host], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env=env)
    lines = queue.Queue()

    def collect():
        for line in app.stdout:
            try:
                lines.put(json.loads(line))
            except ValueError:
                pass
        lines.put({"event": "ended"})

    threading.Thread(target=collect, daemon=True).start()

    def send(command):
        app.stdin.write(command+"\n")
        app.stdin.flush()

    def event(kind, seconds=20):
        until = time.monotonic()+seconds
        while True:
            row = lines.get(timeout=max(0.01, until-time.monotonic()))
            if row.get("event") == kind:
                return row
            if row.get("event") == "ended":
                raise RuntimeError("The fixture host ended")

    def js(expression, page="workspace"):
        send("eval "+page+" "+expression)
        return event("report").get("data")

    def until(read, expected, seconds=20):
        deadline = time.monotonic()+seconds
        while time.monotonic() < deadline:
            value = read()
            if expected(value):
                return value
            time.sleep(.12)
        raise AssertionError(f"Fixture did not reach the requested state. Last value {value!r}")

    def state():
        send("state")
        result = event("state")
        assert set(result["windows"]) in ({"workspace"}, {"workspace", "new-session"}), result
        return result["status"]

    class Speech(BaseHTTPRequestHandler):
        def do_POST(self):
            self.rfile.read(int(self.headers["Content-Length"]))
            answer = b'{"text":"Record a cue"}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(answer)))
            self.end_headers()
            self.wfile.write(answer)

    speech = HTTPServer(("127.0.0.1", 0), Speech)
    threading.Thread(target=speech.serve_forever, daemon=True).start()
    try:
        print("Waiting for the fixture host", flush=True)
        event("ready", 45)
        print("Host ready", flush=True)
        service, path = panel.items.get(timeout=20)
        print("Indicator registered", service, path, flush=True)
        icon = dbus.Interface(bus.get_object(service, path), PROPS)
        menu = dbus.Interface(bus.get_object(service, icon.Get(ITEM, "Menu")), MENU)
        rows = lambda: [(int(row[0]), str(row[1].get("label", ""))) for row in menu.GetLayout(0, 1, ["label"])[1][2]]
        print("Status menu ready", rows(), flush=True)
        rest = icon.Get(ITEM, "IconName")
        until(lambda: js("Boolean(window.__ws?.ui.ready)"), bool)
        js("__ws.call('put',{c:'prefs',id:'setup_hidden',patch:true})")
        js("__ws.call('put',{c:'prefs',id:'talk_key',patch:{control:true,alt:true,shift:true,meta:false,code:'KeyV'}})")
        js("__ws.call('agents.detect',{})")
        js("__ws.call('project.add',{id:__ws.uuid7(),folder:"+json.dumps(str(folder))+"})")
        print("Project added", flush=True)
        project = until(lambda: js("[...__ws.records.projects.values()].find(p=>p.kind==='folder')?.id"), bool)
        js("__ws.call('thought.capture',{id:__ws.uuid7(),project_id:"+json.dumps(project)+",agent:'fixture',source:'typed',text:'script:clock.steps',strokes:[]})")
        print("Fixture task sent", flush=True)
        waiting = until(state, lambda s: len(s["prompts"]) == 1)
        first = until(rows, lambda r: bool(r) and "Which cue starts the timer?" in r[0][1])[0]
        assert "Tea card" in first[1] and "Fixture" in first[1], first
        waiting_icon = icon.Get(ITEM, "IconName")
        assert waiting_icon != rest, (waiting_icon, rest)
        print("Native waiting menu", first, flush=True)
        menu.Event(first[0], "clicked", dbus.Int32(0, variant_level=1), dbus.UInt32(0))
        until(lambda: js("__ws.current()?.id"), lambda current: current == waiting["prompts"][0]["terminal"])
        send("affirm")
        until(state, lambda s: not s["prompts"])
        server = f"http://127.0.0.1:{speech.server_port}"
        js("__ws.call('put',{c:'prefs',id:'speech_by',patch:{model:'fixture',server:"+json.dumps(server)+"}})")
        send("where behind")
        send("capture")
        until(lambda: js("Boolean(window.__speech && document.querySelector('#session-sheet textarea'))", "new-session"), bool)
        assert js("(__speech.talk.source='tone')", "new-session") == "tone"
        send("where behind")
        try:
            subprocess.run(["xdotool", "keydown", "ctrl+alt+shift+v"], check=True)
            until(state, lambda s: s["description"] == "Align52 recording" and s["level"] > 0)
            assert icon.Get(ITEM, "IconName") != waiting_icon
        finally:
            subprocess.run(["xdotool", "keyup", "ctrl+alt+shift+v"], check=True)
        until(state, lambda s: s["level"] is None)
        until(lambda: js("document.querySelector('#session-sheet textarea')?.value", "new-session"), lambda text: text == "Record a cue")
        js("__ws.call('put',{c:'prefs',id:'speech_by',patch:{model:'fixture',server:'http://127.0.0.1:1'}})")
        send("talk-down")
        until(state, lambda s: s["level"] is not None and s["level"] > 0)
        send("talk-up")
        until(lambda: js("document.querySelector('.speech-failure span')?.textContent", "new-session"),
              lambda text: text == "Align52 could not reach the speech service.")
        print("Linux tray, terminal focus, recording level and New session speech checked.", flush=True)
    except BaseException:
        traceback.print_exc()
        raise
    finally:
        if app.poll() is None:
            send('call core.retire {"when":"now"}')
            send("quit")
            try:
                app.wait(timeout=5)
            except subprocess.TimeoutExpired:
                app.kill()
                app.wait()
        bus.close()
        speech.shutdown()
        speech.server_close()


if __name__ == "__main__":
    if len(sys.argv) == 3:
        with tempfile.TemporaryDirectory() as home:
            env = dict(os.environ, HOME=home, XDG_RUNTIME_DIR=home, XDG_CONFIG_HOME=home)
            fixture = [sys.executable, str(Path(__file__).resolve()), "--display", *sys.argv[1:]]
            sys.exit(subprocess.run(["xvfb-run", "-a", "dbus-run-session", "--", *fixture], env=env).returncode)
    if len(sys.argv) != 4 or sys.argv[1] != "--display":
        sys.exit("Usage: linux-status-check.py FIXTURE_HOST FIXTURE_CORE")
    wm = subprocess.Popen(["openbox"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    DBusGMainLoop(set_as_default=True)
    session_bus = dbus.SessionBus()
    session_bus.set_exit_on_disconnect(False)
    panel = Panel(session_bus)
    loop = GLib.MainLoop()
    errors = []
    def fixture():
        try:
            with tempfile.TemporaryDirectory() as directory:
                run(panel, Path(sys.argv[2]).resolve(), Path(sys.argv[3]).resolve(), Path(directory))
        except Exception as exc:
            errors.append(exc)
        finally:
            GLib.idle_add(loop.quit)
    threading.Thread(target=fixture).start()
    loop.run()
    wm.terminate()
    wm.wait(timeout=5)
    if errors:
        raise errors[0]
