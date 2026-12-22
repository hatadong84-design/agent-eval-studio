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
    PORT=3000

RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 \
      python3-pip \
      python3-venv \
      libatomic1 \
      ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY --from=builder /app/dist ./dist
COPY database ./database
COPY datasets ./datasets
COPY runner ./runner
COPY scripts ./scripts

RUN python3 -m pip install --no-cache-dir --break-system-packages -r runner/requirements.txt \
    && python3 -m playwright install --with-deps chromium \
    && mkdir -p /app/storage/uploads

EXPOSE 3000

CMD ["sh", "-c", "node scripts/seed-demo.mjs --with-init && exec node dist/server/main.js"]
