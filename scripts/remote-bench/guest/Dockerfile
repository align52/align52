# A private kernel owns the nested Docker daemon. QEMU needs no host mounts,
# devices or capabilities. Only the guest SSH port is published on Mac loopback.
FROM alpine:latest AS child
RUN tar -cf /child.tar --exclude=child.tar --exclude=proc --exclude=sys --exclude=dev -C / .
FROM alpine:latest AS guest
RUN apk add --no-cache linux-virt docker runc openssh cpio gzip && adduser -D -s /bin/sh bench && addgroup bench docker && passwd -d bench
COPY --from=child /child.tar /child.tar
COPY init.sh /init
RUN chmod 755 /init && mkdir /export && cp /boot/vmlinuz-virt /export/kernel && \
    find . -path ./export -prune -o -path ./proc -prune -o -path ./dev -prune -o -path ./sys -prune -o -path ./boot -prune -o -print | cpio -o -H newc | gzip -1 > /export/guest.gz
FROM alpine:latest
RUN apk add --no-cache qemu-system-aarch64 qemu-system-x86_64
COPY --from=guest /export /opt/a52rt
COPY boot.sh /opt/a52rt/boot.sh
CMD ["sh","/opt/a52rt/boot.sh"]
