FROM rust:bookworm
RUN apt-get update && apt-get install -y --no-install-recommends python3 jq socat netcat-openbsd procps iproute2 && rm -rf /var/lib/apt/lists/* && useradd -m dev
USER dev
WORKDIR /home/dev
RUN curl -fsSL https://claude.ai/install.sh | bash
ENV PATH=/home/dev/.local/bin:$PATH