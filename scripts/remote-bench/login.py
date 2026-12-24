"""Check login-shell selection in the disposable SSH server image."""
import hashlib
import json
import os
from pathlib import Path
import subprocess as sp
import sys

from fixture_environment import clear_session

clear_session()

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "core/tests"))
from remote_session import Wire, child, uid


def unusable(docker, wire, home, exe, terminal):
    listed = json.loads((Path(__file__).resolve().parents[2] /
                         "core/tests/fixtures/agents/codex/hooks-list.json").read_bytes())
    hooks = listed["result"]["data"][0]["hooks"]
    hooks[:] = [hook for hook in hooks if hook["eventName"].lower() != "interrupt"]
    assert len(hooks) == 6
    for hook in hooks:
        hook["command"] = f"'{exe}' hook codex"
    codex = ("#!/bin/sh\ncase \" $* \" in\n"
             "*' --version '*) echo 'codex-cli 0.146.0-[bench]!';;\n"
             "*' app-server '*) IFS= read -r line; IFS= read -r line; IFS= read -r line; "
             "cat <<'HOOKS'\n"+json.dumps(listed)+"\nHOOKS\n;;\n"
             "*) touch \"$HOME/unobserved\";;\nesac\n")
    scripts = {"codex":codex, "agy":"#!/bin/sh\nulimit -c 0\nkill -ILL $$\n",
               "pi":"#!/bin/sh\nexec >/dev/null 2>&1\nexec sleep 30\n"}
    for agent, body in scripts.items():
        raw = body.encode()
        setup = 'cat > "$1"; test "$(sha256sum < "$1" | cut -d" " -f1)" = "$2"; chmod 700 "$1"'
        sp.run(docker+["sh","-ec",setup,"setup",home+"/bin/"+agent,hashlib.sha256(raw).hexdigest()],
               input=raw,check=True,timeout=10)
    rows = wire.call("agents.detect", agents=list(scripts), unchecked=False)["agents"]
    reasons = {row["id"]:row["command_fails"] for row in rows if row["installed"] and not row["supported"]}
    assert next(row["version"] for row in rows if row["id"] == "codex") == "0.146.0-bench"
    assert reasons["codex"] == "Update Codex on this machine because version 0.146.0-bench is too old for Align52."
    assert "cannot start" in reasons["agy"] and "four seconds" in reasons["pi"]
    wire.put(terminal, b"codex; printf 'old-codex-%s\\n' stopped\n")
    wire.screen(terminal, b"old-codex-stopped")
    assert b"could not be observed" in wire.streams[terminal]
    sp.run(docker+["test","!","-e",home+"/unobserved"],check=True,timeout=10)
    print("Old Codex, a signaled program and a timeout were named and excluded.", flush=True)


def run():
    box = os.environ["A52RT_INSIDE"]
    assert box.startswith("a52rt-")
    docker = ["docker", "exec", "-i", box]
    artifacts = Path(os.environ["A52RT_ARTIFACTS"])
    arch = sp.check_output(docker + ["uname", "-m"], text=True).strip()
    binary = json.loads((artifacts / "manifest.json").read_bytes())["targets"][arch + "-unknown-linux-musl"]["binary"]
    exe = "/opt/a52rt-login"
    sp.run(["docker", "cp", str(artifacts / binary["file"]), box + ":" + exe], check=True, timeout=30)
    assert sp.check_output(docker + ["sha256sum", exe], text=True).split()[0] == binary["sha256"]
    script = b'''#!/bin/sh
test "$A52_PROFILE" = target && test "$A52_IMAGE" = present || exit 74
test "$ENV" = "$HOME/extra.env" && test "$ZDOTDIR" = "$HOME/zfiles" || exit 75
case "$1" in
--version) echo '2.1.1 (Claude Code)';;
auth) echo '{"loggedIn":true}';;
*) printf 'agent-%s\n' "$A52_PROFILE";;
esac
'''
    for name in ("bash", "zsh", "fish", "sh", "slow", "broken"):
        home = "/home/a52rt-login-" + name
        shell = sp.check_output(docker + ["sh", "-c", 'command -v "$1"', "shell", name if name not in ("slow","broken") else "bash"], text=True).strip()
        profile = {"bash":".bash_profile", "zsh":".zlogin", "fish":".config/fish/config.fish", "sh":".profile"}.get(name,".bash_profile")
        setup = 'mkdir -p "$1/.config/fish" "$1/bin" "$1/repo"; cat > "$1/bin/claude"; test "$(sha256sum < "$1/bin/claude" | cut -d" " -f1)" = "$2"; chmod 700 "$1/bin/claude"'
        sp.run(docker + ["sh","-ec",setup,"setup",home,hashlib.sha256(script).hexdigest()],input=script,check=True,timeout=10)
        value = 'export A52_PROFILE=target\nexport PATH="$HOME/bin:$PATH"\nexport ENV="$HOME/extra.env" ZDOTDIR="$HOME/zfiles"\n'
        if name == "fish":
            value = 'if status is-login; set -gx A52_PROFILE target; set -gx PATH "$HOME/bin" $PATH; set -gx ENV "$HOME/extra.env"; set -gx ZDOTDIR "$HOME/zfiles"; end\n'
        if name in ("slow","broken"):
            value = "sleep 30\n" if name == "slow" else "exit 9\n"
        sp.run(docker + ["sh","-ec", 'cat > "$1"', "setup",home+"/"+profile], input=value.encode(),check=True,timeout=10)
        if name == "bash":
            sp.run(docker + ["sh","-ec", 'echo "export A52_PROFILE=wrong" > "$1/.profile"', "setup",home],check=True)
        cmd = ["docker","exec","-i","-e","HOME="+home,"-e","SHELL="+shell,"-e","A52_IMAGE=present",box,exe,"proxy","--data",home+"/data","--mux"]
        with child(cmd) as proc:
            w = Wire(proc)
            w.attach(dict(device=uid(),key=os.urandom(32).hex(),register={"name":"shell bench"}), "99.0.0")
            row = w.call("agents.detect", agents=["claude"], unchecked=False)["agents"][0]
            if name in ("slow","broken"):
                assert not row["installed"] and row["command_fails"].startswith("The login shell"), row["command_fails"]
            else:
                assert row["installed"] and row["version"] == "2.1.1" and row["signed_in"], name
                project, terminal = uid(), uid()
                w.call("project.add",id=project,folder=home+"/repo")
                sid = w.call("terminal.open",id=terminal,start={"project":project},cols=100,rows=30,credit=100000)["s"]
                w.put(sid, b"""printf 'profile-%s-%s\\n' "$A52_PROFILE" "$A52_IMAGE"; command -v claude\n""")
                w.screen(sid,b"profile-target-present")
                w.screen(sid,(home+"/data/shims/claude").encode())
                w.put(sid, b"""printf 'locations-%s-%s\\n' "$ZDOTDIR" "$ENV"\n""")
                w.screen(sid, ("locations-"+home+"/zfiles-"+home+"/extra.env").encode())
                direct = w.call("terminal.open",id=uid(),start={"project":project,"argv":[home+"/bin/claude","emit"]},cols=90,rows=20,credit=100000)["s"]
                w.screen(direct,b"agent-target")
                if name == "bash":
                    unusable(docker, w, home, exe, sid)
                w.call("terminal.stop",id=terminal)
            w.call("core.retire",when="idle")
        print(name, "bounded login check passed", flush=True)


if __name__ == "__main__":
    run()
