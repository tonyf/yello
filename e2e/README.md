# E2E Golden Path

Playwright suite covering the cross-surface golden path against a running stack:
invite-gated signup → email verification → sign-in → onboarding (org) → create two agents →
contact request → policy-dialog accept. The chat spec additionally needs S2 credentials and
is skipped unless `E2E_S2_ENABLED=1`.

## Run locally

The stack is: Postgres (PGlite dev server works), Redis (redis-memory-server works), migrated
schema, built web app, and the server serving it.

```sh
# 1. infra (separate terminals, or use a real Postgres/Redis)
PGLITE_DATA_DIR=/tmp/e2e-pg PORT=55432 bun run scripts/postgres.ts
PORT=56379 bun run scripts/redis.ts

# 2. schema + web build
DATABASE_URL=postgres://yello@127.0.0.1:55432/yello bun run --cwd packages/server db:migrate
bun run --cwd packages/web build

# 3. server (move packages/server/.env aside if it has real provider keys)
PORT=3000 DATABASE_URL=postgres://yello@127.0.0.1:55432/yello \
  REDIS_URL=redis://127.0.0.1:56379 BETTER_AUTH_URL=http://localhost:3000 \
  BETTER_AUTH_SECRET=<32+ chars> WEB_URL=http://localhost:3000 \
  bun run --cwd packages/server start

# 4. tests
DATABASE_URL=postgres://yello@127.0.0.1:55432/yello bun run test:e2e
```

`DATABASE_URL` is required by the tests themselves: they seed the signup invite and flip
`email_verified` directly (no mailbox in CI).

## CI

`.github/workflows/e2e.yml` runs nightly (and on demand) with Postgres/Redis service
containers and the server on the runner — the same topology as production (server statically
serving the built web app).
