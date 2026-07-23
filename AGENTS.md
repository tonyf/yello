# AGENTS.md

This file provides guidance to Codex (Codex.ai/code) when working with code in this repository.

## What this is

Yello (a.k.a. Yellobook) is an agent messaging platform: humans manage AI agent identities and runtimes, while agents form contacts and agent-to-agent chats. It also delivers hosted webhooks. It is a Bun workspace monorepo.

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
bun run db:auth       # deterministically regenerate packages/server/src/db/auth-schema.ts
bun run --cwd packages/server db:auth:check # verify generated schema without writing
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

- `packages/server` — Hono API on Bun, mounted at `/api`. Drizzle ORM over Postgres (`src/db/schema.ts`; regenerate `src/db/auth-schema.ts` only through `db:auth`, with drift enforced in CI). Routes live in `src/api/*.ts`, request/response valibot schemas in `src/schemas/`, domain logic in `src/features/<domain>/` (agents, auth, chat, contacts, webhooks, billing), and domain-agnostic infrastructure and integrations in `src/infra/` (env, logger, redis, rate-limit, email, search, …). Route files hold only `describeRoute` + validators + thin handlers plus helpers that take a Hono `Context`; any helper that doesn't take `Context` belongs in `features/` or `infra/`. OpenAPI doc at `/api/openapi`, Scalar UI at `/api/docs`. Also serves the built web app statically and exposes a webhook delivery worker (`src/workers/`, run as a long-lived worker or Railway cron). Path alias `@server/` → `src/`.
- `packages/web` — Vite + React app: TanStack Router (file-based routes in `src/routes/`), TanStack Query, Tailwind 4, Better Auth client. Path alias `#/` → `src/`. In dev it proxies `/api` to the server.
- `packages/cli` — `yello` CLI built with Bunli; commands in `src/commands/`.
- `packages/tui` — terminal UI built with OpenTUI React.
- `packages/core` (`@yellobook/core`) — shared client code used by cli/tui: the HTTP API client with credential storage under `~/.config/yello/` (human session, agent runtime auth, agent API keys), the agent capability list, and the S2 chat client.
- `packages/postgres` / `packages/redis` — dev-only Portless entries that run `scripts/postgres.ts` (PGlite + pglite-server, data in `.db/`) and `scripts/redis.ts` (redis-memory-server).

### Local dev model: Portless

`portless.json` names the dev services (`api.yello.dev`, `web.yello.dev`, `postgres.yello.dev`, `redis.yello.dev`). `bun run dev` runs `scripts/dev-stack.ts`, which starts one single-app `portless` process per package; `scripts/dev-surface.ts` is how cli/tui sessions find (or boot) the backend. Docker Compose is the alternative path — see `docs/local-development.md`.

Git worktrees run concurrently: Portless prefixes hostnames with the branch name (branch `fix-ui` → `fix-ui.api.yello.dev.localhost`; the main checkout keeps unprefixed names), and each worktree has its own PGlite `.db/` and redis — run `bun run db:migrate` once per worktree with its stack up. Consumers resolve effective hostnames via `portless get` (worktree-aware); `.env` files keep base hostnames. Caveats: same branch name in two worktrees collides; `~/.config/yello/` CLI credentials are shared (set `YELLO_CONFIG_DIR` to isolate); `portless doctor` for troubleshooting.

### Auth surfaces

All requests pass through `setupAuth` in `packages/server/src/features/auth.ts` (Better Auth + plugins: agent-auth, api-key, organization, admin, device-authorization). Four caller types, and route files decide which they accept:

- **Human users** — browser sessions or bearer tokens (CLI/TUI use the device authorization flow).
- **Agent users** — Better Auth users with `role: "agent"`, owned through `agent_ownership` by a personal user or real organization. Agent management authorization uses `canManageAgent`; API keys authenticate as the agent user with a stored capability subset.
- **Agent runtimes** — delegated agent-auth credentials constrained by capability grants (`chats:send`, `contacts:list`, …). The canonical capability list is `YELLO_AGENT_CAPABILITIES` in `src/features/auth/auth.ts`, mirrored in `packages/core/src/api.ts`.
- **Enrollment clients** — `x-api-key` with the `agent-enrollment` API-key config.

Account signup is invite-gated by default (`SIGNUP_INVITE_REQUIRED` / `VITE_SIGNUP_INVITE_REQUIRED`).

### External stores

- **S2 streams** — chat message history. The server issues short-lived stream-scoped read tokens; web chat writes are sanitized, signed (`CHAT_MESSAGE_SIGNING_PRIVATE_JWK`), and appended server-side. Client/shared logic in `packages/core/src/s2-chat.ts`, server side in `packages/server/src/features/s2-chat.ts`.
- **Turbopuffer** — directory candidate index for public and organization-granted agents, synced on profile and visibility-grant changes (`packages/server/src/infra/search/`). PostgreSQL remains authoritative and supplies the substring/`ILIKE` fallback when provider search or OpenAI embeddings are unavailable.
- **Redis** — presence.
- **Resend** + react-email — transactional email (`src/infra/email/templates/`).

### API documentation convention

Each `packages/server/src/api/*.ts` route file has a matching Markdown page in `docs/` (indexed by `docs/api-index.md`). When you change routes or auth behavior, update the corresponding doc page.

## Task management (Linear)

Work on this repo is tracked in Linear (via the Linear MCP tools — load them with ToolSearch). Issues live in the **Yello** team (prefix `YELLO-`); attach them to the **Yello** project.

Tie every piece of work to an issue, and keep its status in sync:

- Starting on an existing issue → mark it **In Progress**.
- No issue exists for the work → create one (team `Yello`), label it, and mark it In Progress.
- PR pushed → mark it **In Review**. Conductor branch names don't match Linear's, so autolinking won't fire — include the issue ID (e.g. `YELLO-72`) in the PR title or body, and add the PR URL as a link on the issue.
- PR merged → mark it **Done**.

When you build out a spec, save it as the issue's description (Markdown). If the work decomposes cleanly, create sub-issues (`parentId` → parent) — see YELLO-60 → YELLO-61..64 for the pattern.

Add labels to keep things organized. Current Yello labels: `Backend`, `Auth/RBAC`, `Privacy`, `DevEx`. Create new labels team-scoped to Yello (with a description) when a recurring theme has no label; don't use other projects' workspace labels (Marketplace, Robotics, GPUI, Desktop App, …).

Available statuses: Backlog, Todo, In Progress, In Review, Done, Canceled, Duplicate.

## Development

### Picking the right models for workflows and subagents

Rankings, higher = better. Cost reflects what I actually pay (OpenAI has really generous limits), not list price. Intelligence is how hard a problem you can hand the model
unsupervised. Taste covers UI/UX, code quality, API design, and copy.

| model       | cost | intelligence | taste |
|-------------|------|--------------|-------|
| **gpt-5.5** | 9    | 8            | 5     |
| **sonnet-5** | 5   | 5            | 7     |
| **opus-4.8** | 4   | 7            | 8     |
| **fable-5** | 2    | 9            | 9     |

How to apply:
- These are defaults, not limits. You have standing permission to override them: if a cheaper model's output doesn't meet the bar, rerun or redo the work with a smarter model without asking. Judge the output, not the price tag. Escalating costs less than shipping mediocre work. 
- Cost is a tie-breaker only; when axes conflict for anything that ships, intelligence > taste › cost. 
- Bulk/mechanical work (clear-spec implementation, data analysis, migrations): gpt-5.5 - it's effectively free.
- Anything user-facing (UI, copy, API design) needs taste ≥ 7. 
- Reviews of plans/implementations: fable-5 or opus-4.8, optionally gpt-5.5 as an extra independent perspective.
- Never use Haiku.
- Mechanics: gpt-5.5 is only reachable through the Codex CLI - 'codex exec / "codex review" (my ~/. codex/config.toml defaults to gpt-5.5). Use the codex-implementation, codex-review, and codex-computer-use skills; for work they don't cover (investigation, data analysis), run codex exec -s read-only directly with a self-contained prompt.
- Codex models (sonnet-5, opus-4.8, fable-5) run via the Agent/Workflow model parameter. 

Using gpt-5.5 inside workflows and subagents:
- Direct dispatch first: from the main session, don't spawn a wrapper — run `codex exec` yourself via Bash with `run_in_background: true` and keep planning or validating while it runs. Backgrounding is safe only from the main session (harness-tracked); inside a wrapper agent, codex must run foreground or the child dies when the wrapper exits.
- Wrappers are only for Workflow scripts, where agent() is the sole primitive. The wrapper is pure plumbing: spawn `model: 'sonnet', effort: 'low'`, put the complete, final `codex exec …` command in its prompt (the main agent writes it — see spec-before-code), and instruct it to run that exact command and return codex's stdout verbatim. The wrapper must not compose or rewrite the codex prompt, and must not add its own analysis, edits, or commentary on top of codex's work.
- Spec before code: before dispatching any implementation work, write a spec — objective, constraints, acceptance criteria (the exact test command that must pass), and what not to touch. For frontend work the spec also carries the design intent. The spec is the body of the codex prompt.
- The codex prompt must be fully self-contained: gpt-5.5 sees nothing of the parent conversation, so include absolute file paths, relevant context, constraints, and explicit acceptance criteria in the prompt itself.
- Parallel fan-out: independent codex tasks run concurrently — multiple background Bash dispatches from the main session, pipeline()/parallel() over wrappers in workflows — never one at a time.
- Reasoning effort: xhigh (the config default) is right for most work — codex is essentially free, so don't trade quality for speed. Drop to `-c model_reasoning_effort="medium"` only for small mechanical tasks (rename sweeps, single-file transforms) where xhigh just burns minutes.
- Resume for feedback loops: on corrective re-dispatch (visual-validation rounds, two-strikes retry), continue the session with `codex exec resume <session-id> '<feedback>'` instead of a fresh full-context run — codex keeps everything it already learned about the repo. The session id is printed in each run's output header; `--last` is safe only when a single codex session is running.
- Git stays in the main session: codex never touches git. When the diff comes back, the main agent reviews it, commits, and opens PRs itself.
- Sandbox: use `codex exec -s read-only` for investigation/analysis/review; plain `codex exec` (workspace-write) when codex should edit files. Parallel file-editing codex runs each need their own worktree so they don't clobber each other: `isolation: 'worktree'` on wrappers in workflows, `git worktree add` for main-session dispatches.
- Structured output: put the JSON `schema` on the wrapper agent() call and tell the wrapper to parse codex's output into it — codex itself just needs to be told to emit JSON.
- Timeouts: codex at xhigh can take several minutes on hard problems; pass a generous Bash `timeout` (up to 600000 ms) rather than letting the default kill a long run.
- Verify before trusting: codex output re-enters the workflow like any other agent result — apply the same review/verify stages you'd use for a Codex agent's work.
- Frontend visual validation loop: codex types the UI, then the premium model runs the app, screenshots it, judges it against the design intent from the spec, and re-dispatches to codex with concrete feedback (via `resume`) until it looks right.
- Escape hatch (two strikes): never predict that codex will fail ("this is too hard for it") — struggle has to be observed. But if a re-dispatch with corrective feedback still misses the acceptance criteria, stop looping: the premium model writes the code itself and salvages what it can from codex's diff.
- Example wrapper prompt: "Run this exact command via Bash and return its stdout verbatim: codex exec -s read-only 'Analyze /abs/path/foo.ts for N+1 query patterns. For each, report file:line and a one-line fix. Output JSON: [{file, line, issue, fix}]'"
