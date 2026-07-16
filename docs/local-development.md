# Local Development

Yello supports two local development paths:

- `bun run dev` starts the existing Portless-based web stack.
- `bun run dev:docker` starts a Docker Compose stack with the app, Postgres, and Redis.

## Portless

The Portless path requires the Portless proxy. The best setup is the OS startup service
(portless ≥ 0.13), which survives reboots:

```sh
sudo portless service install      # installs the launchd/systemd service for the :443 proxy
portless service status            # verify
```

One-off alternatives (do not survive reboots):

```sh
sudo portless proxy start --https            # standard URLs (no port suffix)
portless proxy start --port 1355 --https     # no sudo; URLs include :1355
```

Then:

```sh
bun run dev                  # api + web + pglite postgres + redis
bun run dev:cli -- whoami    # CLI against the Portless backend (auto-starts it if needed)
bun run dev:tui              # TUI, same backend discovery
bun run db:migrate           # migrations against the Portless postgres
```

`bun run dev` runs `scripts/dev-stack.ts`, which starts one single-app `portless` process
per package (server, web, postgres, redis) instead of Portless's multi-app runner — that is
what makes git worktrees work (see below). `scripts/dev-surface.ts` discovers (or boots) the
backend for the CLI/TUI; if the proxy is down it prints the commands above. The web dev
server resolves its `/api` proxy target from `portless get api.yello.dev`, so it works on
any proxy port; override with `API_PROXY_TARGET` if needed. `db:migrate` resolves the
Portless hostname in `DATABASE_URL` to the live local port the same way the server does.

### Git worktrees

Each git worktree runs its own concurrent copy of the stack. Portless prefixes hostnames
with the branch name: the main checkout keeps `api.yello.dev.localhost`, while a worktree
on branch `fix-ui` gets `fix-ui.api.yello.dev.localhost` (and likewise for web, postgres,
redis). Consumers resolve the effective hostname through `portless get`, which is
worktree-aware, so `.env` files keep the unprefixed base hostnames everywhere.

Each worktree also gets its own PGlite data dir (`.db/` inside the worktree) and its own
in-memory redis. Setting up a new worktree:

```sh
bun install                  # per-worktree node_modules
# copy packages/*/.env from the main checkout (they are untracked)
bun run dev                  # start the stack (registers the prefixed routes)
bun run db:migrate           # then migrate this worktree's fresh PGlite DB
```

Caveats:

- Two worktrees on the **same branch name** still collide — the prefix is derived from the
  branch. The main checkout on `main`/`master` gets no prefix.
- `bun run db:migrate` needs the worktree's postgres route registered, so start the stack
  (or at least `bun run dev`) before migrating.
- CLI/TUI credentials in `~/.config/yello/` are shared across worktrees; set
  `YELLO_CONFIG_DIR` to isolate a worktree's sessions.
- `portless doctor` is the troubleshooting entry point (proxy health, routes, trust store).

If you run the proxy on a custom port (e.g. :1355), also set `WEB_URL` in
`packages/server/.env` to include that port — the device-authorization URL printed by
`yello login` is built from it.

Two dev-flow notes:

- Account signup is invite-gated by default (`SIGNUP_INVITE_REQUIRED`); set it (and
  `VITE_SIGNUP_INVITE_REQUIRED`) to `false` locally if you want open signup, or create
  invites from the dashboard.
- Agent API keys are minted only from the web dashboard (Agents → agent → API keys); the
  CLI consumes them via `YELLO_API_KEY`, and the TUI stores pasted keys per agent.

External search and billing writes are asynchronous. In another terminal, run the long-lived worker when testing them:

```sh
bun run --cwd packages/server worker:external-sync
```

Use `cron:external-sync` for one batch, `external-sync:backfill` to enqueue all current search and billing subjects, and
`s2:reconcile-orphans` to enqueue deletion for S2 `chats/` streams that no longer have Postgres metadata.
Both external-sync entrypoints require `DATABASE_URL`, `S2_BASIN`, and `S2_ACCESS_TOKEN` before claiming any work,
regardless of `NODE_ENV`, so a worker cannot lease durable chat cleanup it is unable to perform. Without provider keys,
normal local CRUD still commits and search reads fall back to Postgres; only the reconciliation worker is unavailable.

## Docker Compose

Start the stack:

```sh
bun run dev:docker
```

Open the web app at:

```txt
http://localhost:5173
```

The API is exposed at:

```txt
http://localhost:3000
```

Compose starts these services:

- `web`: Vite dev server for `packages/web`.
- `server`: Bun dev server for `packages/server`.
- `postgres`: PostgreSQL 17 with database `yello`.
- `redis`: Redis 7.

The web container proxies `/api` to the server container through `API_PROXY_TARGET=http://server:3000`.
The server container overrides local infrastructure URLs with:

```sh
DATABASE_URL=postgres://yello:yello@postgres:5432/yello
REDIS_URL=redis://redis:6379
```

Presence v2 works with the defaults in development: 60s leases, 20s heartbeats, 8 sessions per user, and `BETTER_AUTH_SECRET` as the fallback signing secret. Override with `PRESENCE_LEASE_TTL_SECONDS`, `PRESENCE_HEARTBEAT_INTERVAL_SECONDS`, `PRESENCE_MAX_SESSIONS_PER_USER`, or `PRESENCE_TOKEN_SECRET` only when testing those behaviors.

The source tree is bind-mounted into the app containers, so TypeScript and React changes hot reload without rebuilding. Rebuild the image after dependency changes:

```sh
docker compose build
```

Run database migrations against the Compose Postgres service:

```sh
bun run dev:docker:migrate
```

Run the CLI against the Compose server:

```sh
bun run dev:cli:docker -- whoami
bun run dev:cli:docker -- login
bun run dev:cli:docker -- login --agent --name "local docker agent"
```

The Docker-specific CLI script sets `YELLO_SERVER_URL=http://localhost:3000`.
If you set `YELLO_SERVER_URL` yourself, `scripts/dev-surface.ts` uses that URL
instead of discovering or starting a Portless backend.

Stop the stack:

```sh
bun run dev:docker:down
```

To remove local Compose data as well:

```sh
docker compose down -v
```
