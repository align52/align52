"""Run successive saved cells with the project's kernelspec. stdout is JSON lines."""
import json
import os
import secrets
import subprocess
import sys
import tempfile

try:
    from jupyter_client import BlockingKernelClient
    from jupyter_client.connect import write_connection_file
    from jupyter_client.kernelspec import KernelSpecManager, NoSuchKernel
except ImportError:
    sys.exit("Jupyter client is missing from this project's Python.")

cell = json.loads(sys.stdin.readline())
name = cell["kernel"] or "python3"
try:
    spec = KernelSpecManager().get_kernel_spec(name)
except NoSuchKernel:
    sys.exit(f"Jupyter kernel {name} is missing.")

# Keep the kernel in the driver's Unix process group / Windows job. It and
# its children then share stop, the time budget and normal teardown.
with tempfile.TemporaryDirectory() as folder:
    connection, _ = write_connection_file(
        os.path.join(folder, "connection.json"), key=secrets.token_hex(32).encode("ascii")
    )
    argv = [arg.replace("{connection_file}", connection)
               .replace("{resource_dir}", spec.resource_dir)
               .replace("{prefix}", sys.prefix) for arg in spec.argv]
    if argv[0] in ("python", "python3", f"python{sys.version_info.major}.{sys.version_info.minor}"):
        argv[0] = sys.executable
    env = {**os.environ, **{k: os.path.expandvars(v) for k, v in spec.env.items()}}
    try:
        kernel = subprocess.Popen(argv, env=env, stdin=subprocess.DEVNULL,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except FileNotFoundError:
        sys.exit(f"Jupyter kernel executable {argv[0]} is missing.")
    client = BlockingKernelClient(connection_file=connection)
    try:
        client.load_connection_file()
        client.start_channels()
        client.wait_for_ready(timeout=20)
        while cell:
            msg_id = client.execute("".join(cell["source"]), allow_stdin=False)
            failed = False
            while True:
                msg = client.get_iopub_msg(timeout=30)
                if msg["parent_header"].get("msg_id") != msg_id:
                    continue
                kind, data = msg["msg_type"], msg["content"]
                if kind == "status" and data.get("execution_state") == "idle":
                    break
                if kind in ("stream", "display_data", "execute_result", "error", "clear_output", "update_display_data"):
                    print(json.dumps({**data, "output_type": kind}), flush=True)
                    failed |= kind == "error"
            print("\x1e" + ("failed" if failed else "finished"), flush=True)
            line = sys.stdin.readline()
            cell = json.loads(line) if line else None
    except Exception:
        sys.exit("Notebook kernel stopped responding.")
    finally:
        client.stop_channels()
        kernel.kill()
        kernel.wait()
