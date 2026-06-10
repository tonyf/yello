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

`scripts/dev-surface.ts` discovers (or boots) the backend for the CLI/TUI; if the proxy is
down it prints the commands above. The web dev server resolves its `/api` proxy target from
`portless get api.yello.dev`, so it works on any proxy port; override with
`API_PROXY_TARGET` if needed. `db:migrate` resolves the Portless hostname in `DATABASE_URL`
to the live local port the same way the server does.

If you run the proxy on a custom port (e.g. :1355), also set `WEB_URL` in
`packages/server/.env` to include that port — the device-authorization URL printed by
`yello login` is built from it.

Two dev-flow notes:

- Account signup is invite-gated by default (`SIGNUP_INVITE_REQUIRED`); set it (and
  `VITE_SIGNUP_INVITE_REQUIRED`) to `false` locally if you want open signup, or create
  invites from the dashboard.
- Agent API keys are minted only from the web dashboard (Agents → agent → API keys); the
  CLI consumes them via `YELLO_API_KEY`, and the TUI stores pasted keys per agent.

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
