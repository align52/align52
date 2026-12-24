"""Install a private identity only inside the disposable nested SSH client."""
import os
from pathlib import Path
import subprocess as sp
import sys
import shutil

from fixture_environment import clear_session

clear_session()

env = os.environ
outer = env["A52RT_SSH"]
inside = env["A52RT_INSIDE"]
assert outer.startswith("a52rt-") and inside.startswith("a52rt-")
config = Path(env["A52RT_SSH_CONFIG"])
# ssh-keygen asks for the new passphrase over the bench's pipe helper.
locked = config.with_name("encrypted")
shutil.copyfile(config.with_name("identity"), locked)
locked.chmod(0o600)
sp.run(["ssh-keygen", "-q", "-p", "-P", "", "-f", str(locked)], stdin=sp.DEVNULL,
       stdout=sp.DEVNULL, stderr=sp.DEVNULL, timeout=15, check=True)

def put(name, data):
    sp.run(["docker", "exec", "-i", outer, "sh", "-ec",
            'umask 077; mkdir -p /root/.ssh; cat > "/root/.ssh/$1"', "fixture", name],
           input=data, timeout=10, check=True)
put("identity", config.with_name("identity").read_bytes())
put("known_hosts", config.with_name("known_hosts").read_bytes())
put("config", f"""Host a52rt-nested
  HostName {inside}
  HostKeyAlias inside
  User bench
  IdentityFile /root/.ssh/identity
  StrictHostKeyChecking yes
  BatchMode yes
""".encode())
sp.run([sys.argv[1], "--exact", "targets::tests::real_transports", "--ignored"],
       check=True, timeout=180)
