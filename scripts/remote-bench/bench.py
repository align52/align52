#!/usr/bin/env python3
"""bench.py self-test | bench.py run COMMAND ... (fixture names in A52RT_*)."""
import contextlib
import os
from pathlib import Path
import secrets
import signal
import subprocess as sp
import sys
import tempfile
import time
import uuid

from fixture_environment import clear_session

clear_session()

HERE = Path(__file__).resolve().parent


def run(cmd, **kwargs):
    return sp.run(cmd, check=True, timeout=kwargs.pop("timeout", 60), **kwargs)


def docker(*args, **kwargs):
    return run(["docker", *args], **kwargs)


@contextlib.contextmanager
def bench(vm_address=None):
    tag = "a52rt-" + uuid.uuid4().hex[:12]
    with tempfile.TemporaryDirectory(prefix="a52rt-") as tmp, contextlib.ExitStack() as cleanup:
        folder = Path(tmp)
        config = folder / "config"
        identity = folder / "identity"
        password = folder / "password"
        password.write_text(secrets.token_urlsafe(32) + "\n")
        password.chmod(0o600)
        askpass = folder / "askpass"
        askpass.write_text('#!/bin/sh\nexec cat "$A52RT_PASSWORD_FILE"\n')
        askpass.chmod(0o700)
        env = dict(os.environ, HOME=tmp, DOCKER_CONFIG=os.environ.get("DOCKER_CONFIG", str(Path.home() / ".docker")), A52RT_SSH_CONFIG=str(config),
                   A52RT_PASSWORD_FILE=str(password), SSH_ASKPASS=str(askpass),
                   SSH_ASKPASS_REQUIRE="force", DISPLAY="a52rt", SSH_AUTH_SOCK="")
        run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "bench",
             "-f", str(identity)], env=env)
        image = tag + "-sshd"
        net = tag + "-net"

        def remove(*args):
            result = sp.run(["docker", *args], capture_output=True, text=True, timeout=45)
            if result.returncode and not any(m in result.stderr.lower() for m in
                                             ("no such container", "no such image", "not found")):
                raise RuntimeError(f"Could not remove {args[-1]}: {result.stderr.strip()}")

        cleanup.callback(remove, "image", "rm", image)
        docker("build", "-q", "-t", image, str(HERE), timeout=300)
        docker("network", "create", net, stdout=sp.DEVNULL)
        cleanup.callback(remove, "network", "rm", net)

        def start(role, img, *command, publish=False):
            name = tag + "-" + role
            cleanup.callback(remove, "rm", "-f", name)
            address = vm_address if vm_address and role == "ssh" else "127.0.0.1"
            docker("run", "-d", "--rm", "--name", name, "--network", net,
                   "--tmpfs", "/tmp:noexec,nosuid,nodev",
                   *(["-p", f"{address}::22"] if publish else []),
                   img, *command, stdout=sp.DEVNULL)
            return name

        # A finite outer deadline also bounds detached fixtures if the harness dies.
        debian = "debian:bookworm"
        if os.environ.get("A52RT_WINDOW_VITE") == "1":
            debian = tag + "-vite"
            cleanup.callback(remove, "image", "rm", debian)
            docker("build", "-q", "-t", debian, "-f", str(HERE / "Dockerfile.vite"), str(HERE), timeout=300)
            env["A52RT_WINDOW_VITE"] = "1"
        for role, base in (("alpine", "alpine:latest"), ("debian", debian)):
            env["A52RT_" + role.upper()] = start(role, base, "sleep", "1800")
        if os.environ.get("A52RT_WINDOW_PROJECT") == "1":
            env["A52RT_CHECKOUT"] = start("checkout", "rust:bookworm", "sleep", "1800")
            sandbox_prefix = tag + "-sb-"
            env["A52RT_SANDBOX_PREFIX"] = sandbox_prefix

            def remove_owner_sandboxes():
                for kind, field in (("container", "Names"), ("network", "Name")):
                    command = ["ps", "-a"] if kind == "container" else ["network", "ls"]
                    names = docker(*command, "--filter", "name=" + sandbox_prefix, "--format",
                                   "{{." + field + "}}", capture_output=True, text=True).stdout.splitlines()
                    for name in names:
                        if name.startswith(sandbox_prefix):
                            if kind == "container":
                                remove("rm", "-f", name)
                            else:
                                remove("network", "rm", name)

            cleanup.callback(remove_owner_sandboxes)
        for role in ("ssh", "jump", "inside"):
            name = start(role, image, publish=role != "inside")
            env["A52RT_" + role.upper()] = name
            if role == "jump":
                docker("exec", name, "sed", "-i", "s|/usr/bin/fish$|/bin/tcsh|", "/etc/passwd")
                docker("exec", name, "test", "-x", "/bin/tcsh")
            docker("exec", "-i", name, "chpasswd", input=b"bench:" + password.read_bytes())
            docker("exec", "-i", "-u", "bench", name, "sh", "-ec",
                   "umask 077; cat > /home/bench/.ssh/authorized_keys", input=identity.with_suffix(".pub").read_bytes())
            # sshd's server key exists before it reports its listening socket.
            deadline = time.monotonic() + 30
            while "Server listening on" not in docker("logs", name, capture_output=True, text=True).stderr:
                if time.monotonic() >= deadline:
                    raise RuntimeError("sshd did not listen")
                time.sleep(0.1)
            key = docker("exec", name, "cat", "/etc/ssh/ssh_host_ed25519_key.pub", capture_output=True).stdout
            with (folder / "known_hosts").open("ab") as known:
                known.write(role.encode() + b" " + key)
            host, port = (name, "22") if role == "inside" else docker(
                "port", name, "22/tcp", capture_output=True, text=True).stdout.strip().split(":")
            expected = vm_address if vm_address and role == "ssh" else "127.0.0.1"
            if role != "inside" and host != expected:
                raise RuntimeError("The SSH fixture is bound to the wrong interface.")
            with config.open("a") as out:
                out.write(f"Host a52rt-{role}\n  HostName {host}\n  Port {port}\n  HostKeyAlias {role}\n")
                if role == "inside":
                    out.write("  ProxyJump a52rt-jump\n")
        if os.environ.get("A52RT_NESTED") == "1":
            nested_image = tag + "-guest"
            cleanup.callback(remove, "image", "rm", nested_image)
            docker("build", "-q", "-t", nested_image, str(HERE / "guest"), timeout=450)
            guest = start("guest", nested_image, publish=True)
            docker("cp", str(identity.with_suffix(".pub")), guest + ":/run/bench.pub")
            deadline = time.monotonic() + 180
            while True:
                logs = docker("logs", guest, capture_output=True, text=True)
                if "a52rt-guest-ready" in logs.stdout:
                    break
                if time.monotonic() >= deadline or "Kernel panic" in logs.stdout:
                    raise RuntimeError("The isolated nested engine did not start. " + logs.stdout[-2000:])
                time.sleep(0.5)
            key = next(line for line in logs.stdout.splitlines() if line.startswith("ssh-ed25519 "))
            with (folder / "known_hosts").open("a") as known:
                known.write("guest " + key + "\n")
            address, port = docker("port", guest, "22/tcp", capture_output=True, text=True).stdout.strip().split(":")
            assert address == "127.0.0.1"
            with config.open("a") as out:
                out.write(f"Host a52rt-guest\n  HostName {address}\n  Port {port}\n  HostKeyAlias guest\n")
            env["A52RT_GUEST"] = "a52rt-guest"
        with config.open("a") as out:
            out.write(f'''Host *
  User bench
  IdentityFile "{identity}"
  IdentityAgent none
  IdentitiesOnly yes
  StrictHostKeyChecking yes
  GlobalKnownHostsFile /dev/null
  UserKnownHostsFile "{folder / "known_hosts"}"
  UpdateHostKeys no
  ConnectTimeout 10
  NumberOfPasswordPrompts 1
''')
        yield env


def self_test(env):
    for alias, auth in (("ssh", "password"), ("ssh", "publickey"), ("inside", "publickey")):
        result = run(["ssh", "-F", env["A52RT_SSH_CONFIG"], "-T", "-o",
                      "PreferredAuthentications=" + auth, "a52rt-" + alias, "id -un"],
                     env=env, stdout=sp.PIPE)
        assert result.stdout == b"bench\n"
    for role in ("ALPINE", "DEBIAN"):
        assert docker("exec", env["A52RT_" + role], "cat", "/etc/os-release",
                      capture_output=True).stdout
    print("Password, key, ProxyJump, Alpine and Debian passed.")


if __name__ == "__main__":
    def interrupt(*_):
        raise SystemExit(1)
    signal.signal(signal.SIGTERM, interrupt)
    signal.signal(signal.SIGHUP, interrupt)
    with bench() as environment:
        if sys.argv[1:] == ["self-test"]:
            self_test(environment)
        elif sys.argv[1:2] == ["run"] and len(sys.argv) >= 3:
            run(sys.argv[2:], env=environment, timeout=1500)
        else:
            sys.exit(__doc__)
