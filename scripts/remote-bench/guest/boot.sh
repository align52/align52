#!/bin/sh
set -eu
timeout 60 sh -c 'while ! test -s /run/bench.pub; do sleep .1; done'
case $(uname -m) in
  aarch64) set -- qemu-system-aarch64 -machine virt -cpu cortex-a72; console=ttyAMA0 ;;
  x86_64) set -- qemu-system-x86_64 -machine q35 -cpu max; console=ttyS0 ;;
  *) exit 1 ;;
esac
exec timeout 1200 "$@" -accel tcg -m 1800 -smp 2 -nographic -no-reboot \
  -kernel /opt/a52rt/kernel -initrd /opt/a52rt/guest.gz -append "console=$console rdinit=/init panic=1" \
  -fw_cfg name=opt/a52rt.pub,file=/run/bench.pub \
  -netdev user,id=bench,hostfwd=tcp::22-:22 -device virtio-net-pci,netdev=bench
