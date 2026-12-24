#!/usr/bin/env python3
"""Exercise the Windows host transport from the Fusion VM against one disposable SSH endpoint."""
import argparse
import contextlib
import ipaddress
import json
import os
from pathlib import Path
import re
import signal
import subprocess as sp
import tempfile
import uuid
import zipfile

from bench import bench, docker

ROOT = Path(__file__).resolve().parents[2]


def run(*args, **kwargs):
    return sp.run(args, check=kwargs.pop("check", True), timeout=kwargs.pop("timeout", 60), **kwargs)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, help="dedicated SSH config for the VM")
    parser.add_argument("--host", default=os.environ.get("ALIGN52_WIN_HOST"), help="VM alias in the SSH configuration")
    parser.add_argument("--test-binary", type=Path, required=True)
    parser.add_argument("--host-binary", type=Path, required=True)
    opts = parser.parse_args()
    host = opts.host
    if not host:
        parser.error("Supply --host or set ALIGN52_WIN_HOST.")
    if not re.fullmatch(r"[a-zA-Z0-9][\w.-]*", host):
        raise ValueError("Choose a VM SSH alias.")
    options = ["-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "UpdateHostKeys=no"]
    if opts.config:
        options += ["-F", str(opts.config.resolve(strict=True))]

    def guest(command, **kwargs):
        return run("ssh", *options, host, command, **kwargs)

    peer, _, guest_ip, _ = guest("$env:SSH_CONNECTION", capture_output=True, text=True).stdout.split()
    if not all(ipaddress.IPv4Address(ip).is_private and not ipaddress.IPv4Address(ip).is_loopback
               for ip in (peer, guest_ip)):
        raise ValueError("The SSH session must use the private VM network.")
    route = run("/sbin/route", "-n", "get", guest_ip, capture_output=True, text=True).stdout
    interface = re.search(r"^\s*interface: ((?:vmnet|bridge)\d+)\s*$", route, re.M)
    if not interface or not re.search(r"\binet " + re.escape(peer) + r"\s",
                                      run("/sbin/ifconfig", interface[1], capture_output=True, text=True).stdout):
        raise ValueError("The guest is not connected through the Mac’s VM-facing interface.")
    root = os.environ.get("ALIGN52_WIN_ROOT", r"C:\test-work").replace("\\", "/")
    if not re.fullmatch(r"[A-Za-z]:/[\w /-]+", root):
        raise ValueError("Choose the VM checkout root.")
    folder = root + "/a52rt-" + uuid.uuid4().hex
    with tempfile.TemporaryDirectory(prefix="a52rt-windows-", dir=ROOT / "build") as tmp, contextlib.ExitStack() as cleanup:
        cleanup.callback(guest, f"""$ErrorActionPreference='Stop'
if (Test-Path -LiteralPath '{folder}') {{
    $exe = [IO.Path]::GetFullPath('{folder}/host-tests.exe')
    Get-Process -Name host-tests -ErrorAction SilentlyContinue | Where-Object Path -eq $exe | ForEach-Object {{
        $_.Kill($true)
        if (!$_.WaitForExit(10000)) {{ throw 'The Windows transport test is still running.' }}
    }}
    Remove-Item -Recurse -Force -LiteralPath '{folder}'
}}""")
        guest(f"""$ErrorActionPreference='Stop'
New-Item -ItemType Directory -Path '{folder}' | Out-Null
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
icacls '{folder}' /inheritance:r /grant:r "*${{sid}}:(OI)(CI)F" | Out-Null
exit $LASTEXITCODE""")
        with bench(vm_address=peer) as env:
            area = Path(tmp)
            address = docker("port", env["A52RT_SSH"], "22/tcp", capture_output=True, text=True).stdout.strip()
            ip, port = address.split(":")
            assert ip == peer and port.isdecimal()
            key = docker("exec", env["A52RT_SSH"], "cat", "/etc/ssh/ssh_host_ed25519_key.pub", capture_output=True).stdout
            (area / "known_hosts").write_bytes(b"fixture " + key)
            other_key = docker("exec", env["A52RT_JUMP"], "cat", "/etc/ssh/ssh_host_ed25519_key.pub", capture_output=True).stdout
            assert key.split()[1] != other_key.split()[1]
            (area / "changed_hosts").write_bytes(b"fixture " + other_key)
            settings = f"""Host a52rt-ssh
  HostName {ip}
  Port {port}
  User bench
  HostKeyAlias fixture
  UserKnownHostsFile "{folder}/known_hosts"
  GlobalKnownHostsFile none
  IdentitiesOnly yes
  IdentityAgent none
  UpdateHostKeys no
  HostKeyAlgorithms ssh-ed25519
  ConnectTimeout 10
"""
            (area / "ssh.config").write_text(settings + "  IdentityFile none\n  PreferredAuthentications password\n")
            key_settings = settings + f'  IdentityFile "{folder}/identity"\n  PreferredAuthentications publickey\n'
            (area / "key.config").write_text(key_settings)
            (area / "changed.config").write_text(key_settings.replace("/known_hosts", "/changed_hosts"))
            images = ROOT / "build/remote-linux"
            archive = area / "test.zip"
            with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=1) as out:
                out.write(opts.host_binary, "align52-app.exe")
                out.write(opts.test_binary, "host-tests.exe")
                for name in ("known_hosts", "changed_hosts", "ssh.config", "key.config", "changed.config"):
                    out.write(area / name, name)
                out.write(Path(env["A52RT_SSH_CONFIG"]).with_name("identity"), "identity")
                out.write(env["A52RT_PASSWORD_FILE"], "password")
                for target in json.loads((images / "manifest.json").read_bytes())["targets"].values():
                    name = target["gzip"]["file"]
                    out.write(images / name, "images/" + name)
                out.write(images / "manifest.json", "images/manifest.json")
                for dll in opts.test_binary.parent.parent.glob("*.dll"):
                    out.write(dll, dll.name)
            with archive.open("rb") as stream:
                guest(f"$f=[IO.File]::Create('{folder}/test.zip'); try {{ [Console]::OpenStandardInput().CopyTo($f) }} finally {{ $f.Dispose() }}",
                      stdin=stream, timeout=180)
            print(f"Guest {guest_ip} to SSH at {ip}:{port} on {interface[1]}.", flush=True)
            result = guest(f"""$ErrorActionPreference='Stop'
Set-Location '{folder}'
Expand-Archive -LiteralPath test.zip -DestinationPath .
$env:PATH="$env:SystemRoot/System32/OpenSSH;$env:PATH"
$env:HOME=$env:USERPROFILE='{folder}'
$env:A52RT_ARTIFACTS='{folder}/images'
$env:A52RT_HOST_APP='{folder}/align52-app.exe'
$env:A52RT_SSH_CONFIG='{folder}/ssh.config'
$env:A52RT_KEY_CONFIG='{folder}/key.config'
$env:A52RT_CHANGED_CONFIG='{folder}/changed.config'
$env:A52RT_PASSWORD_FILE='{folder}/password'
$env:TEMP='{folder}'
$env:TMP='{folder}'
$wsl = ./host-tests.exe --exact targets::tests::wsl_verbose_utf16_preserves_names_and_explains_version_one
if ($LASTEXITCODE -or !($wsl -match '1 passed; 0 failed;')) {{ throw 'Recorded WSL discovery failed.' }}
Write-Output 'Recorded WSL discovery passed.'
$test = Start-Process ./host-tests.exe -NoNewWindow -PassThru -RedirectStandardOutput result.txt -ArgumentList @(
  '--exact', 'targets::tests::one_ssh_endpoint_accepts_a_cold_and_a_warm_host', '--ignored', '--nocapture')
try {{
    if (!$test.WaitForExit(90000)) {{ throw 'The Windows transport test exceeded its deadline.' }}
}} finally {{
    if (!$test.HasExited) {{ $test.Kill($true); $test.WaitForExit() }}
    Get-Content result.txt
}}
exit $test.ExitCode""", timeout=180, stdout=sp.PIPE, text=True, check=False)
            print(result.stdout)
            if result.returncode:
                raise RuntimeError(f"The Windows transport test exited with status {result.returncode}.")
            if "1 passed; 0 failed;" not in result.stdout:
                raise RuntimeError("The Windows host executable did not run the endpoint test.")
            log = docker("logs", env["A52RT_SSH"], capture_output=True, text=True).stderr
            for method in ("password", "publickey"):
                if log.count(f"Accepted {method} for bench ") != 1:
                    raise RuntimeError(f"The SSH server did not confirm exactly one {method} login.")


if __name__ == "__main__":
    def interrupt(*_):
        raise InterruptedError("The VM SSH check was interrupted.")

    signal.signal(signal.SIGTERM, interrupt)
    main()
