# Argus runs under Bun at runtime — required for the bun:sqlite driver.
#
# Two stages. The build stage installs every dependency and runs `next build`.
# The runtime stage installs production dependencies only (its own install, so
# no slow cross-stage node_modules copy) and takes just the built `.next` from
# the build stage. Playwright, drizzle-kit, eslint, TypeScript, Tailwind and
# tests/ never reach the image.
#
# Bun is pinned to the same version as CI (.bun-version) and the base image to a
# digest, so the image and CI run the same runtime. Bump both together (Dependabot
# opens the PR for the image).
ARG BUN_IMAGE=oven/bun:1.3.14-alpine@sha256:5acc90a93e91ff07bf72aa90a7c9f0fa189765aec90b47bdbf2152d2196383c0

FROM ${BUN_IMAGE} AS build
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

# We run `next start` under Bun (not standalone) because the SQLite driver is
# loaded via createRequire and isn't captured by Next tracing.
COPY . .
RUN bun run build && rm -rf .next/cache

FROM ${BUN_IMAGE} AS runtime
WORKDIR /app

LABEL org.opencontainers.image.source="https://github.com/RohiRIK/argus" \
      org.opencontainers.image.title="Argus" \
      org.opencontainers.image.description="Self-hosted Microsoft 365 admin notification and reporting system"

# ARGUS_OLLAMA_URL: localhost inside the container is the container itself;
# Compose maps host.docker.internal to the Docker host (extra_hosts).
ENV NODE_ENV=production \
    PORT=8100 \
    ARGUS_ENV=production \
    ARGUS_DB_PATH=/app/data/argus.db \
    ARGUS_OLLAMA_URL=http://host.docker.internal:11434/v1 \
    NEXT_TELEMETRY_DISABLED=1

COPY package.json bun.lock ./
# next lists @playwright/test as an optional peer, which bun installs even with
# --production; the app never uses it.
RUN bun install --frozen-lockfile --production \
  && rm -rf node_modules/@playwright node_modules/playwright node_modules/playwright-core \
     /root/.bun/install/cache

# Only what runs: the build output, plus the TypeScript the container scripts run
# directly with Bun (migrate, seed, container-start, auth:*, db:backup), the
# migrations, and the report plugin manifests/fixtures read from disk.
COPY --from=build /app/.next ./.next
COPY tsconfig.json next.config.mjs ./
COPY drizzle ./drizzle
COPY examples ./examples
COPY scripts ./scripts
COPY src ./src

# /app stays root-owned and read-only to the app. Writable: the data volume and
# Next's cache dir (a tmpfs under read_only in docker-compose.yml).
RUN mkdir -p /app/data /app/.next/cache && chown bun:bun /app/data /app/.next/cache

USER bun
# HTTPS (self-signed on first boot, or ARGUS_TLS_CERT_FILE/KEY_FILE). Next itself
# listens on 127.0.0.1:8180 inside the container only.
EXPOSE 8100

# Checks the loopback app port, so it works with HTTPS on or off.
HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 \
  CMD ["bun", "-e", "const p=process.env.ARGUS_TLS==='off'?(process.env.PORT||8100):(process.env.ARGUS_INTERNAL_PORT||8180);fetch('http://127.0.0.1:'+p+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

# Apply migrations + seed default templates, then serve over HTTPS.
CMD ["sh", "-c", "bun run db:migrate && bun run db:seed && exec bun run start:container"]
