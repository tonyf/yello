FROM oven/bun:1.4.0-slim

WORKDIR /app

COPY package.json bun.lock .bun-version ./
COPY packages ./packages

RUN bun install --ignore-scripts --frozen-lockfile

# VITE_* variables are inlined into the web bundle at build time. Railway only
# exposes service variables to Docker builds through declared ARGs, so every
# VITE_ variable the bundle reads must be threaded through here.
ARG VITE_SERVER_URL
ARG VITE_SIGNUP_INVITE_REQUIRED
ENV VITE_SERVER_URL=$VITE_SERVER_URL \
	VITE_SIGNUP_INVITE_REQUIRED=$VITE_SIGNUP_INVITE_REQUIRED

RUN bun run --cwd packages/web build
RUN bun prune --production
RUN bun run --cwd packages/server drizzle-kit --version

USER bun

CMD ["bun", "run", "--no-env-file", "--cwd", "packages/server", "start"]
