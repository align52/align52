#!/bin/sh
set -eu
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
# runc needs a real root mount for pivot_root. The kernel's initial
# ramfs cannot serve as the old root of a container namespace.
if [ ! -e /a52rt-root ]; then
    mkdir /newroot
    mount -t tmpfs -o size=1200m tmpfs /newroot
    cp -a /bin /etc /home /lib /opt /root /sbin /usr /var /init /child.tar /newroot/
    mkdir -p /newroot/tmp /newroot/dev /newroot/sys /newroot/proc /newroot/run
    chmod 1777 /newroot/tmp
    touch /newroot/a52rt-root
    exec switch_root /newroot /init
fi
mkdir -p /proc /sys /dev /run
mount -t proc proc /proc
mount -t sysfs sys /sys
mount -t devtmpfs dev /dev
mkdir -p /dev/pts /sys/fs/cgroup /run/sshd
mount -t devpts devpts /dev/pts
mount -t cgroup2 none /sys/fs/cgroup
modprobe qemu_fw_cfg
modprobe virtio_pci
modprobe virtio_net
modprobe veth
ip link set lo up
ip link set eth0 up
ip address add 10.0.2.15/24 dev eth0
ip route add default via 10.0.2.2 dev eth0
mkdir -p /home/bench/.ssh
cat /sys/firmware/qemu_fw_cfg/by_name/opt/a52rt.pub/raw > /home/bench/.ssh/authorized_keys
chown -R bench:bench /home/bench/.ssh
chmod 700 /home/bench/.ssh
chmod 600 /home/bench/.ssh/authorized_keys
ssh-keygen -A >/dev/null
# Only a Unix socket exists, inside this throwaway VM.
dockerd --userland-proxy=false --iptables=false --ip6tables=false --bridge=none --storage-driver=vfs > /run/engine.log 2>&1 &
if ! timeout 90 sh -c 'until docker info >/dev/null 2>&1; do pidof dockerd >/dev/null || exit 1; sleep .2; done'; then tail /run/engine.log; exit 1; fi
docker import /child.tar a52rt-child >/dev/null
docker run -d --rm --network none --name a52rt-child a52rt-child sleep 1100 >/dev/null
cat /etc/ssh/ssh_host_ed25519_key.pub
echo a52rt-guest-ready
exec /usr/sbin/sshd -D -e -o PasswordAuthentication=no -o AllowUsers=bench -o AllowTcpForwarding=no
