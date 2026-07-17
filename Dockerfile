FROM oven/bun:1.3.14-slim

WORKDIR /app

COPY package.json bun.lock .bun-version ./
COPY packages ./packages

RUN bun install --ignore-scripts --frozen-lockfile
RUN bun run --cwd packages/web build

USER bun

CMD ["bun", "run", "--cwd", "packages/server", "start"]
