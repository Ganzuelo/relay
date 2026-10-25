FROM node:22-bookworm-slim@sha256:de170b39439eb0e5a3444ad7d60b015614a381e10fecae2e30ec9e735122f38d
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv git ripgrep ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /home/agent && chown node:node /home/agent
ENV HOME=/home/agent
WORKDIR /home/agent
USER node
CMD ["sleep", "infinity"]
