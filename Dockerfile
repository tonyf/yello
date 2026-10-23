FROM public.ecr.aws/docker/library/node:24-bookworm-slim AS node-runtime
FROM oven/bun:1.4.2-slim

# React Router's prerender server uses the Node.js runtime during docs builds.
COPY --from=node-runtime /usr/local/bin/node /usr/local/bin/node

WORKDIR /app

# VITE_* variables are inlined into the web bundle at build time. Render and
# Railway pass service variables to Docker builds as build args, which are only
# visible through declared ARGs, so every VITE_ variable the bundle reads is
# threaded through here.
ARG VITE_SERVER_URL
ARG VITE_SIGNUP_INVITE_REQUIRED
ARG VITE_SOCIAL_PROVIDERS
ARG VITE_APP_VERSION
ARG RENDER_GIT_COMMIT
# Railway's commit variable stays until Railway is decommissioned (docs/render-cutover.md).
ARG RAILWAY_GIT_COMMIT_SHA
ENV VITE_SERVER_URL=$VITE_SERVER_URL \
	VITE_SIGNUP_INVITE_REQUIRED=$VITE_SIGNUP_INVITE_REQUIRED \
	VITE_SOCIAL_PROVIDERS=$VITE_SOCIAL_PROVIDERS \
	VITE_APP_VERSION=${VITE_APP_VERSION:-${RENDER_GIT_COMMIT:-$RAILWAY_GIT_COMMIT_SHA}}

COPY package.json bun.lock .bun-version ./
COPY packages ./packages
COPY patches ./patches

RUN bun install --ignore-scripts --frozen-lockfile
RUN bun run --cwd packages/web build
RUN bun run --cwd packages/site build
# CI uploads maps from its matching web build. Do not serve source files publicly.
RUN find packages/web/dist -name '*.map' -delete
RUN bun run --cwd packages/docs build

USER bun
CMD ["bun", "run", "--no-env-file", "--cwd", "packages/server", "start"]
