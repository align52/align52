"""Only run inside bench.py's context. Test both released ELFs in both userspaces."""
import hashlib
import json
import os
from pathlib import Path
import subprocess as sp
import sys

from fixture_environment import clear_session

clear_session()

def run(cmd, **kwargs):
    return sp.run(cmd, check=True, timeout=kwargs.pop("timeout", 60), **kwargs)


artifacts = Path(os.environ["A52RT_ARTIFACTS"])
manifest = json.loads((artifacts / "manifest.json").read_text())
for distro in ("ALPINE", "DEBIAN"):
    container = os.environ["A52RT_" + distro]
    shell = run(["docker", "exec", container, "readlink", "/bin/sh"], capture_output=True,
                text=True).stdout.strip()
    assert Path(shell).name == {"ALPINE": "busybox", "DEBIAN": "dash"}[distro], shell
    for triple, files in manifest["targets"].items():
        binary = files["binary"]
        source = artifacts / binary["file"]
        content = source.read_bytes()
        assert hashlib.sha256(content).hexdigest() == binary["sha256"]
        assert content[:6] == b"\x7fELF\x02\x01"  # 64-bit, little endian
        machine = int.from_bytes(content[18:20], "little")
        assert machine == {"aarch64-unknown-linux-musl": 183, "x86_64-unknown-linux-musl": 62}[triple]
        path = "/opt/" + binary["file"]
        run(["docker", "cp", str(source), f"{container}:{path}"])
        # The ready line is serve's own signal after taking its lock and binding.
        run(["docker", "exec", container, "timeout", "45", "sh", "-ec", '''
            awk '$2 == "/tmp" && $4 ~ /noexec/ { found=1 } END { exit !found }' /proc/mounts
            actual=$(sha256sum < "$1")
            [ "${actual%% *}" = "$2" ]
            [ "$("$1" --version)" = "$3" ]
            home=$(mktemp -d /home/a52rt.XXXXXXXX)
            export HOME="$home"
            mkdir -m 700 "$home/core"
            mkfifo "$home/ready"
            "$1" serve --data "$home/core" > "$home/ready" &
            pid=$!
            trap 'kill "$pid" 2>/dev/null || :; wait "$pid" || :; rm -rf "$home"' EXIT
            IFS= read -r line < "$home/ready"
            [ "$line" = ready ]
            [ -S "$home/core/core.sock" ]
            kill -TERM "$pid"
            wait "$pid"
        ''', "check", path, binary["sha256"], manifest["build"].split("+")[0]])
        print(f"{distro.lower()} {triple} --version and serve passed", flush=True)

# The private server is reached through the jump host. Fish's login output
# must be consumed before READY/NEED, and never reach the binary mux reader.
run(["docker", "exec", "-u", "bench", os.environ["A52RT_INSIDE"], "sh", "-ec",
     """mkdir -p ~/.config/fish; echo 'echo bench-login' > ~/.config/fish/config.fish"""])
run([sys.argv[1], "--exact", "rollout_through_shells_and_fish_ssh_reaches_a_real_core",
     "--ignored", "--nocapture"], timeout=300)

run([sys.argv[1], "--exact", "a_remote_fixture_keeps_its_question_and_session_through_reconnect"],
    env=dict(os.environ, A52RT_REMOTE_SESSION_CONTAINERS="1"), timeout=180)

run([sys.executable, str(Path(__file__).with_name('login.py'))], timeout=180)
