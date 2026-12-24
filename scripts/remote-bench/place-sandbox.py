"""Offline parent-service and Docker bench. No SSH, image pulls or agent programs."""
import os
from pathlib import Path
import secrets
import shutil
import signal
import subprocess as sp
import tempfile

from fixture_environment import clear_session

clear_session()

root = Path(__file__).resolve().parents[2]
target = root / ".target"
prefix = "a52dev-" + secrets.token_hex(6) + "-"
socket = sp.check_output(["docker", "context", "inspect", "--format", "{{.Endpoints.docker.Host}}"],
                         text=True, timeout=10).strip()
if not socket.startswith("unix:///"):
    raise SystemExit("Select a local Unix Docker socket.")
docker = shutil.which("docker")
env = {key: value for key, value in os.environ.items() if key in (
    "PATH", "RUSTUP_HOME", "CARGO_HOME", "CARGO_PROFILE_DEV_DEBUG", "CARGO_INCREMENTAL", "CARGO_BUILD_JOBS")}
env.update(DOCKER_HOST=socket, A52RT_SANDBOX_PREFIX=prefix, CARGO_NET_OFFLINE="true",
           CARGO_TARGET_DIR=str(target), RUSTUP_HOME=os.environ.get("RUSTUP_HOME", str(Path.home()/".rustup")),
           CARGO_HOME=os.environ.get("CARGO_HOME", str(Path.home()/".cargo")))
target.mkdir(exist_ok=True)


def cli(*args):
    return sp.check_output([docker, *args], env=env, text=True, timeout=30).strip()


def owned(kind, field):
    return [name for name in cli(kind, "ls", *(["-a"] if kind == "container" else []),
                                 "--filter", "name=" + prefix, "--format", "{{." + field + "}}").splitlines()
            if name.startswith(prefix)]


def interrupted(*_):
    raise SystemExit(1)


signal.signal(signal.SIGTERM, interrupted)
with tempfile.TemporaryDirectory(dir=target, prefix=prefix) as home:
    env.update(HOME=home, TMPDIR=str(target), PATH=str(Path(docker).parent) + ":" + env["PATH"])
    for image in ("debian:bookworm", "alpine:3",
                  "docker.io/library/buildpack-deps:bookworm-curl@sha256:47829a8a72a39ce95fd43d0676572a3e6b7488caa2d6cadae9fe90b0ff77e755"):
        cli("image", "inspect", "--format", "{{.Id}}", image)
    resources = (("container", "Names"), ("network", "Name"), ("volume", "Name"))
    if any(owned(*pair) for pair in resources):
        raise SystemExit("Bench name collision.")
    try:
        sp.run(["cargo", "test", "--locked", "--test", "places", "--", "--ignored", "--exact",
                "machine_sandbox_copies_reviews_and_settles_on_its_parent", "--nocapture"],
               cwd=root/"core", env=env, timeout=300, check=True)
    finally:
        for kind, field in resources:
            for name in owned(kind, field):
                cli(kind, "rm", *(["-f"] if kind == "container" else []), name)
        if any(owned(*pair) for pair in resources):
            raise SystemExit("Bench cleanup failed for " + prefix)
        print("No containers, networks or volumes left for", prefix, flush=True)
