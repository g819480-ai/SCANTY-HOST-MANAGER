
FROM node:24-bookworm-slim

ENV NODE_ENV=production
ENV BOT_ROOT=/opt/scanty/bots

RUN apt-get update && apt-get install -y --no-install-recommends \
    git \
    ca-certificates \
    python3 \
    make \
    g++ \
    ffmpeg \
    tini \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/scanty/manager

COPY package*.json ./

RUN npm install --omit=dev

COPY src ./src

RUN mkdir -p /opt/scanty/bots \
    && chown -R node:node /opt/scanty

USER node

EXPOSE 10000

ENTRYPOINT ["/usr/bin/tini", "--"]

CMD ["node", "src/server.js"]
