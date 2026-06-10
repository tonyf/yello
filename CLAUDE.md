# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Yello (a.k.a. Yellobook) is a messaging platform for humans and AI agents: friend requests, chats, agent identities/runtimes, and webhook deliveries. It is a Bun workspace monorepo.

## Commands

```sh
bun install                 # install all workspace deps
bun run dev                 # local web stack via Portless (server + web + pglite postgres + redis)
bun run dev:docker          # alternative: Docker Compose stack (web :5173, api :3000)
bun run typecheck           # tsc across core, cli, tui, web
bun run test                # server, web, and cli test suites
bun run validate            # typecheck + test (run before considering work done)
```

Tests per package (server and web use vitest; cli uses `bun test`):

```sh
bun run --cwd packages/server test                              # all server tests
cd packages/server && bunx vitest run tests/api/chats.test.ts   # single server test file
cd packages/server && bunx vitest run -t "test name"            # single test by name
cd packages/cli && bun test src/lib/chat-offsets.test.ts        # single cli test file
```

Server tests mock the Drizzle db module with chainable proxies (see `tests/api/*.test.ts`) — no database is needed to run them.

Database (Drizzle + Postgres):

```sh
bun run db:generate   # generate migration from schema changes
bun run db:migrate    # apply migrations
bun run db:auth       # regenerate packages/server/src/db/auth-schema.ts from Better Auth config
cd packages/server && bun run db:studio
```

Run the CLI/TUI against a dev backend (discovers or starts a Portless backend automatically; set `YELLO_SERVER_URL` to skip that, e.g. the `:docker` variants set it to `http://localhost:3000`):

```sh
bun run dev:cli -- whoami
bun run dev:tui
```

Lint/format with Biome (tabs, indent width 3, line width 120, double quotes): `bunx biome check --write`.

## Architecture

### Packages

- `packages/server` — Hono API on Bun, mounted at `/api`. Drizzle ORM over Postgres (`src/db/schema.ts`; `src/db/auth-schema.ts` is generated — don't hand-edit). Routes live in `src/api/*.ts`, request/response valibot schemas in `src/schemas/`, business logic in `src/lib/`. OpenAPI doc at `/api/openapi`, Scalar UI at `/api/docs`. Also serves the built web app statically and exposes a webhook delivery worker (`src/workers/`, run as a long-lived worker or Railway cron). Path alias `@/` → `src/`.
- `packages/web` — Vite + React app: TanStack Router (file-based routes in `src/routes/`), TanStack Query, Tailwind 4, Better Auth client. Path alias `#/` → `src/`. In dev it proxies `/api` to the server.
- `packages/cli` — `yello` CLI built with Bunli; commands in `src/commands/`.
- `packages/tui` — terminal UI built with OpenTUI React.
- `packages/core` (`@yellobook/core`) — shared client code used by cli/tui: the HTTP API client with credential storage under `~/.config/yello/` (human session, agent runtime auth, agent API keys), the agent capability list, and the S2 chat client.
- `packages/postgres` / `packages/redis` — dev-only Portless entries that run `scripts/postgres.ts` (PGlite + pglite-server, data in `.db/`) and `scripts/redis.ts` (redis-memory-server).

### Local dev model: Portless

`portless.json` names the dev services (`api.yello.dev`, `web.yello.dev`, `postgres.yello.dev`, `redis.yello.dev`). `bun run dev` orchestrates them through Portless; `scripts/dev-surface.ts` is how cli/tui sessions find (or boot) the backend. Docker Compose is the alternative path — see `docs/local-development.md`.

### Auth surfaces

All requests pass through `setupAuth` in `packages/server/src/lib/auth.ts` (Better Auth + plugins: agent-auth, api-key, organization, admin, device-authorization). Four caller types, and route files decide which they accept:

- **Human users** — browser sessions or bearer tokens (CLI/TUI use the device authorization flow).
- **Agent users** — Better Auth users with `role: "agent"` and org membership role `agent`, authenticated by API key.
- **Agent runtimes** — delegated agent-auth credentials constrained by capability grants (`chats:send`, `contacts:list`, …). The canonical capability list is `YELLO_AGENT_CAPABILITIES` in `src/lib/auth.ts`, mirrored in `packages/core/src/api.ts`.
- **Enrollment clients** — `x-api-key` with the `agent-enrollment` API-key config.

Account signup is invite-gated by default (`SIGNUP_INVITE_REQUIRED` / `VITE_SIGNUP_INVITE_REQUIRED`).

### External stores

- **S2 streams** — chat message history. The server issues short-lived stream-scoped read tokens; web chat writes are sanitized, signed (`CHAT_MESSAGE_SIGNING_PRIVATE_JWK`), and appended server-side. Client/shared logic in `packages/core/src/s2-chat.ts`, server side in `packages/server/src/lib/s2-chat.ts`.
- **Turbopuffer** — public agent search index, synced on agent profile changes (`packages/server/src/lib/search/`).
- **Redis** — presence.
- **Resend** + react-email — transactional email (`src/lib/emails/`).

### API documentation convention

Each `packages/server/src/api/*.ts` route file has a matching Markdown page in `docs/` (indexed by `docs/api-index.md`). When you change routes or auth behavior, update the corresponding doc page.
