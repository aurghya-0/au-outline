FROM node:22-bookworm-slim AS web
WORKDIR /build
RUN corepack enable && corepack prepare pnpm@12.29.0 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build:web

FROM oven/bun:1.5.0 AS server-build
WORKDIR /build
COPY --from=web /build/node_modules ./node_modules
COPY package.json ./
COPY sync-server ./sync-server
RUN bun build sync-server/src/main.ts --target=bun --outfile=/out/server.js

FROM oven/bun:1.5.0
WORKDIR /app
RUN groupadd --system --gid 10001 app \
  && useradd --system --uid 10001 --gid app --home-dir /app --shell /usr/sbin/nologin app \
  && mkdir -p /data/blobs \
  && chown -R app:app /app /data
COPY --from=server-build /out/server.js /app/server.js
COPY --from=web /build/dist-web /app/dist-web
RUN printf '#!/bin/sh\nexec bun /app/server.js "$@"\n' > /usr/local/bin/au-outline-sync \
  && chmod +x /usr/local/bin/au-outline-sync
USER app
ENV AU_OUTLINE_DATA_DIR=/data \
    AU_OUTLINE_WEB_DIR=/app/dist-web \
    AU_OUTLINE_BIND=0.0.0.0:8787
VOLUME ["/data"]
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["au-outline-sync", "healthcheck", "http://127.0.0.1:8787/api/health"]
CMD ["bun", "/app/server.js"]
