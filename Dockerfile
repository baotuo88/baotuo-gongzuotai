FROM node:22-bookworm AS build

WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
RUN corepack enable && corepack prepare pnpm@9.11.0 --activate

COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .

# The repository's checked-in SQLite binaries target desktop Electron. Build a
# native binding for this Linux Node image and bundle it with the Web server.
RUN pnpm rebuild better-sqlite3 \
  && node -e "const fs=require('node:fs');const path=require('node:path');const pkg=path.dirname(path.dirname(require.resolve('better-sqlite3')));const source=path.join(pkg,'build','Release','better_sqlite3.node');const target='src/host/native/linux-'+process.arch+'/better_sqlite3.node';fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(source,target)"
RUN pnpm build

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    PAIPIANGE_DATA_DIR=/data \
    PAIPIANGE_BROWSER_PATH=/usr/bin/chromium

WORKDIR /app
# Chromium needs a writable config/cache directory even with a temporary profile.
RUN apt-get update && apt-get install -y --no-install-recommends chromium ffmpeg ca-certificates fonts-noto-cjk python3 && rm -rf /var/lib/apt/lists/* \
  && groupadd --system app && useradd --system --gid app --create-home --home-dir /home/app app
RUN corepack enable && corepack prepare pnpm@9.11.0 --activate
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --prod --frozen-lockfile --ignore-scripts
COPY --from=build --chown=app:app /app/lib ./lib
COPY --from=build --chown=app:app /app/dist ./dist
RUN mkdir -p /data && chown app:app /data
USER app
ENV HOME=/home/app
EXPOSE 8080
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "lib/server.js"]
