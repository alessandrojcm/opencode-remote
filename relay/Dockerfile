# The relay Machine: the official Tailscale client in front of the relay server (ADR 0007).
# Build context: this directory, after `pnpm --filter @remote-opencode/relay build` (dist/main.mjs
# is self-contained).
FROM tailscale/tailscale:v1.106.5 AS tailscale

FROM node:26.12.0-alpine
RUN apk add --no-cache ca-certificates
COPY --from=tailscale /usr/local/bin/tailscale /usr/local/bin/tailscaled /usr/local/bin/
COPY dist/main.mjs /app/main.mjs
COPY start.sh /app/start.sh
CMD ["/bin/sh", "/app/start.sh"]
