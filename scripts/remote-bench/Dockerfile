FROM alpine:latest
RUN apk add --no-cache openssh bash zsh fish tcsh && adduser -D -s /usr/bin/fish bench \
    && mkdir -p /run/sshd /home/bench/.ssh && chmod 700 /home/bench/.ssh \
    && chown -R bench:bench /home/bench
CMD ["sh", "-ec", "ssh-keygen -A >/dev/null && exec timeout 1800 /usr/sbin/sshd -D -e -o PermitRootLogin=no -o AllowUsers=bench -o PasswordAuthentication=yes -o AllowAgentForwarding=no -o X11Forwarding=no -o AllowTcpForwarding=local"]
