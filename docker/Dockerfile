# SuperStationAutomation² server. Build context = repository root (compose.yml builds from the Git URL + tag).
FROM node:22-alpine
# update.sh removes only old images with this label (never other dangling images of the host)
LABEL org.dm5xx.app=superstationautomation2
# tzdata: the API token time windows use the server's local time (TZ, set by compose.yml / .env)
RUN apk add --no-cache tzdata
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY LICENSE ./
COPY src ./src
COPY public ./public
# user manual for the Help tab
COPY docs/manual ./docs/manual
RUN mkdir -p /data && chown node:node /data
# reachable in the LAN; the port is fixed here (Settings > Network shows "set by the environment")
ENV NODE_ENV=production SSA_DATA_DIR=/data SSA_HOST=0.0.0.0 PORT=3000 SSA_DOCKER=1
VOLUME /data
EXPOSE 3000
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD wget -qO- "http://127.0.0.1:${PORT}/api/health" >/dev/null || exit 1
CMD ["node", "src/index.js"]
