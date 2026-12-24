# Windows test machines

Run the scripts from the checkout containing the commit to test. For a Fusion VM, set ALIGN52_WIN_HOST to its SSH alias and ALIGN52_VMX to its VM configuration file. For x64 hardware, set ALIGN52_TOWER_HOST and use --tower. ALIGN52_WIN_ROOT selects the test directory on Windows and defaults to C:\test-work. Under that directory the scripts share repo.git, checkout and target. Jobs take an exclusive checkout lock. Hardware runs at lower priority and uses half the logical cores by default.

Before creating a new guest, set ALIGN52_VM_DIR to the parent directory, ALIGN52_VM_NAME to a Windows computer name and ALIGN52_VM_PUBLIC_KEY to the dedicated public-key filename. Use the same computer name when building the seed and creating the VM. Set ALIGN52_VMX to the resulting VM configuration before running the lifecycle scripts.

```sh
scripts/winvm/up.sh
scripts/winvm/test.sh
scripts/winvm/test.sh --arm64
scripts/winvm/test.sh --arm64 --batch-agents
scripts/winvm/test.sh HEAD~1 -- --test launch
scripts/winvm/test.sh --x64 --repeat 40 two_thoughts_launched_at_once_in_one_project_each_get_their_own_terminal -- --test launch
scripts/winvm/host.sh --arm64
scripts/winvm/host.sh --x64 --run
scripts/winvm/test.sh --tower
scripts/winvm/test.sh --tower --batch-agents --system-console
scripts/winvm/host.sh --tower --run
scripts/winvm/desktop.sh --dry-run
scripts/winvm/gpu.sh --dry-run
scripts/winvm/shell.sh
scripts/winvm/status.sh
scripts/winvm/down.sh
```

`test.sh` sends a committed revision to the machine's bare repository over SSH. It runs the Windows CI sequence in `core` with stable Rust, rustfmt, Clippy and Cargo; the suite runs with `--no-fail-fast`, so a failing test file never keeps the ones after it from running. The default target is `x86_64-pc-windows-msvc`. Windows runs the resulting binaries under emulation. Use `--arm64` for native ARM64. The guest kernel and scheduler are ARM64 on both runs. A GitHub x64 runner still provides independent native-x64 coverage.

The checkout is `C:\test-work\checkout`. Both architectures reuse `C:\test-work\target`, with Cargo's target-specific subdirectories. Test runs and interactive shells acquire the same exclusive checkout lock. A job that finds it held waits for it, a quarter of an hour at most: several worktrees send their jobs to one machine. Close the active shell before starting a job. Local edits on the Windows checkout block automated switches; a file that differs from its commit in its line endings alone is not one. Commit Mac worktree changes before testing. Plain `git push winvm my-branch` transfers a branch, and `test.sh my-branch` selects it for testing.

`host.sh` does for the host what `test.sh` does for the core: format, the pages, the core and the host by `host/scripts/build.ps1`, Clippy, the host's tests, and the runnable folder `C:\test-work\checkout\host\target\<target>-pc-windows-msvc\release\Align52` with its zip. It builds inside the checkout (`host\target`, `ui\node_modules`), not in `C:\test-work\target`. With `--run` it then starts the app for some three minutes through `host/scripts/smoke.ps1`.

Use --batch-agents to exercise Windows batch launchers. Use --system-console to exercise the console included with Windows. Desktop and GPU scripts can run --dry-run. A desktop round requires the operator to provide an available desktop.

## Host and media

Use VMware Fusion on an Apple Silicon Mac with at least 100 GB of free space **before** fetching media. Use the directory and computer name supplied in the environment. Stage the two private installation images in the sibling media directory. The VM uses six vCPUs, NAT, USB 3, an 80 GB sparse NVMe disk, and up to 12 GiB RAM capped at half the host's memory. Snapshots, suspend files, Cargo targets and installer caches consume additional host space.

On a fresh Mac, generate the dedicated key. Keep the private key and the rendered answer file outside Git.

```sh
umask 077
mkdir -p ~/.ssh
ssh-keygen -t ed25519 -f "${ALIGN52_VM_PUBLIC_KEY%.pub}" -C windows-test -N ''
```

Use the ARM64 Windows 11 Pro image from the Fusion catalog. Verify the catalog digest before conversion.

```sh
lib='/Applications/VMware Fusion.app/Contents/Library'
here=$(cd scripts/winvm && pwd)
media="$ALIGN52_VM_DIR/$ALIGN52_VM_NAME-media"
mkdir -p "$media" && cd "$media"
"$lib/vmw_esd2iso" getesdurl --edition Professional --lang en-us
"$lib/vmw_esd2iso" getesd --edition Professional --lang en-us
# Compare this SHA-1 with the catalog output before converting.
shasum ./*.esd
shasum -a 256 ./*.esd > SHA256SUMS
unzip -q "$lib/isoimages/arm64/drivers-arm64.zip" 'vmxnet3/*' 'wddmvideo/*'
"$lib/vmw_esd2iso" generateiso --esd "$(ls "$PWD"/*.esd)" \
  --drivers "$PWD/vmxnet3/Win10_1709/ARM64,$PWD/wddmvideo/Win10_1709/ARM64"
mkdir -p install-mount
image=$(ls "$PWD"/[0-9]*.iso)
shasum -a 256 "$image" >> SHA256SUMS
hdiutil attach -readonly -nobrowse -mountpoint "$PWD/install-mount" "$image"
python3 "$here/boot-iso.py" "$image" install-mount/efi/microsoft/boot/efisys_noprompt.bin unattended-boot.iso
hdiutil detach "$PWD/install-mount"
python3 "$here/make-seed.py" "$PWD"
"$here/create.sh"
```

The boot ISO uses Microsoft's no-keypress EFI loader. The seed disc contains the public SSH key, bootstrap script and rendered answer file. Windows Setup wipes disk 0 and creates the local administrator `align52`. Attach these discs only to the new, empty VM. The account password is stored under **Align52 Windows VM local administrator** in the Mac login Keychain. The Fusion encryption password is a separate Keychain item. Windows is installed without a product key. The owner is responsible for a Windows licence.

Before first boot, enable **Settings → Encryption → Only the files needed to support a virtual TPM**, save the password in the login Keychain, then choose **Add Device → Trusted Platform Module → Add**. Start the VM. Windows installs itself, signs in once, installs VMware Tools and enables OpenSSH Server with public-key authentication. Bootstrap writes its log to `C:\Windows\Temp\align52-bootstrap.log`.

## SSH and Git

Configure the chosen SSH alias with strict host-key checking, a dedicated identity and known-hosts file. For a Fusion guest, use the absolute path of this checkout’s proxy.sh as its ProxyCommand. The proxy uses ALIGN52_VMX and the adjacent vmrun.py. Match the VM’s public host key to the one published by bootstrap through Fusion before recording it. Set ALIGN52_WIN_REMOTE if the test repository uses a different SSH remote.

## Provisioning and snapshots

Once SSH is available, detach installation media and remove the private seed ISO after powering off the guest. Take the powered-off `clean` snapshot before installing development tools. From the Mac, install the tools over SSH and reboot so Windows can finish the driver and SDK installations.

```sh
scp scripts/winvm/provision.ps1 "$ALIGN52_WIN_HOST:provision.ps1"
ssh "$ALIGN52_WIN_HOST" 'powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File provision.ps1'
ssh "$ALIGN52_WIN_HOST" 'shutdown.exe /r /t 5'
```

Run a full build, then take the powered-off `tools` snapshot. Use Windows shutdown for a disk-only snapshot. Use `down.sh` for normal suspend between test runs.

```sh
vmx="$ALIGN52_VMX"
scripts/winvm/vmrun.py listSnapshots "$vmx" showTree
scripts/winvm/vmrun.py snapshot "$vmx" tools
# Restore only after saving work. This discards later guest changes.
scripts/winvm/vmrun.py revertToSnapshot "$vmx" tools
scripts/winvm/up.sh
```

Restoring a snapshot rewinds the guest bare repository, checkout and build cache together. The next test pushes the requested Mac commit again.
