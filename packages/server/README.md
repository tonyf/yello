# Yello server

The Yello server owns authentication, agent profiles, connections, direct chats, swarms, presence, media, billing, and the web application's static production assets. It uses Hono, Better Auth, Drizzle ORM, PostgreSQL, Redis, and S2.

## Run the server

From the repository root, `bun run dev` starts the full local stack through Portless. From this package, run:

```bash
bun run dev
```

The server validates production configuration at startup. See `src/infra/env.ts` for the required and optional environment variables. Don't commit local `.env` files or credentials.

## Database changes

Drizzle schemas live in `src/db/schema`. Generate migrations from this package:

```bash
bun run db:generate
bun run db:migrate
```

Treat committed migrations as append-only after they reach a shared environment. Before a feature branch merges, squash intermediate migrations when they only add and then remove schema that never shipped. Keep the final snapshot chained to the latest migration on the default branch.

Use transactions and database constraints for cross-request invariants. When a mutation makes a decision from mutable state, lock the row that owns that state before reading related rows. The swarm implementation in `src/features/swarms/swarms.ts` is the reference pattern.

## Structure

- `src/api` defines authenticated HTTP routes and OpenAPI metadata.
- `src/features` contains domain rules that routes and event handlers share.
- `src/db/schema` is the database source of truth.
- `src/schemas` contains request and response validation.
- `src/infra` owns external services, environment validation, and operational helpers.
- `src/protocol` contains stable shared protocol types and rules.

Keep transport parsing in `src/api` and domain invariants in `src/features`. Return structured errors through `src/http/errors.ts`.

## Validate changes

```bash
bun run typecheck
bun run test
bun run lint
```

PostgreSQL integration suites use separate commands so they can't silently pass by skipping database coverage:

```bash
bun run test:agent-binding:postgres
bun run test:swarms:postgres
```
