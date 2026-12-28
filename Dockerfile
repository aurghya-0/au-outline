FROM node:22-bookworm-slim AS web
WORKDIR /build
RUN npm install -g pnpm@12.29.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build:web

FROM golang:1.24-bookworm AS server-build
WORKDIR /src
COPY sync-server/go.mod sync-server/go.sum ./
RUN go mod download
COPY sync-server/ ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/au-outline-sync ./cmd/au-outline-sync

FROM alpine:3.21
RUN apk add --no-cache ca-certificates tzdata \
  && addgroup -S -g 10001 app \
  && adduser -S -D -H -u 10001 -G app app \
  && mkdir -p /data/blobs /app \
  && chown -R app:app /data /app
WORKDIR /app
COPY --from=server-build /out/au-outline-sync /usr/local/bin/au-outline-sync
COPY --from=web /build/dist-web /app/dist-web
ENV AU_OUTLINE_DATA_DIR=/data \
    AU_OUTLINE_WEB_DIR=/app/dist-web \
    AU_OUTLINE_LISTEN=0.0.0.0:8787
USER app
VOLUME ["/data"]
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["au-outline-sync", "healthcheck", "http://127.0.0.1:8787/api/health"]
ENTRYPOINT ["au-outline-sync"]
