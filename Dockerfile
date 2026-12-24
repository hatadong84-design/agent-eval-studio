# =============================================================================
# Stage 1: Build NestJS server & Vite React client
# =============================================================================
FROM node:20-bookworm-slim AS builder

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

# =============================================================================
# Stage 2: Runtime (Node 20 + Python 3 + Playwright Chromium)
# =============================================================================
FROM node:20-bookworm-slim AS runtime

ENV NODE_ENV=production \
    PYTHON_BIN=python3 \
    BROWSER_HEADLESS=true \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    PORT=3000

RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 \
      python3-pip \
      python3-venv \
      libatomic1 \
      ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system appgroup \
    && useradd --system --gid appgroup --home /app appuser

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY --from=builder /app/dist ./dist
COPY database ./database
COPY datasets ./datasets
COPY runner ./runner
COPY scripts ./scripts

RUN python3 -m pip install --no-cache-dir --break-system-packages -r runner/requirements-runtime.txt \
    && mkdir -p /ms-playwright /app/storage/uploads \
    && python3 -m playwright install --with-deps chromium \
    && chown -R appuser:appgroup /app /ms-playwright

USER appuser

EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["sh", "-c", "node scripts/seed-demo.mjs --with-init && exec node dist/server/main.js"]
