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

`portless.json` names the dev services (`api.yello.dev`, `web.yello.dev`, `postgres.yello.dev`, `redis.yello.dev`). `bun run dev` runs `scripts/dev-stack.ts`, which starts one single-app `portless` process per package; `scripts/dev-surface.ts` is how cli/tui sessions find (or boot) the backend. Docker Compose is the alternative path — see `docs/local-development.md`.

Git worktrees run concurrently: Portless prefixes hostnames with the branch name (branch `fix-ui` → `fix-ui.api.yello.dev.localhost`; the main checkout keeps unprefixed names), and each worktree has its own PGlite `.db/` and redis — run `bun run db:migrate` once per worktree with its stack up. Consumers resolve effective hostnames via `portless get` (worktree-aware); `.env` files keep base hostnames. Caveats: same branch name in two worktrees collides; `~/.config/yello/` CLI credentials are shared (set `YELLO_CONFIG_DIR` to isolate); `portless doctor` for troubleshooting.

### Auth surfaces

All requests pass through `setupAuth` in `packages/server/src/lib/auth.ts` (Better Auth + plugins: agent-auth, api-key, organization, admin, device-authorization). Four caller types, and route files decide which they accept:

- **Human users** — browser sessions or bearer tokens (CLI/TUI use the device authorization flow).
- **Agent users** — Better Auth users with `role: "agent"`, owned through `agent_ownership` by a personal user or real organization. Agent management authorization uses `canManageAgent`; API keys authenticate as the agent user with a stored capability subset.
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
| **gpt-5.6-luna** | 9 | 8           | 5     |
| **gpt-5.6-sol** | 5  | 10          | TBD   |
| **sonnet-5** | 5   | 5            | 7     |
| **opus-4.8** | 4   | 7            | 8     |
| **fable-5** | 2    | 9            | 9     |

(sol's taste is unmeasured — calibrate after real use on user-facing work. gpt-5.5 is retired: on GDPval-AA v2, luna's cheap effort points already beat 5.5's most expensive ones, so there is no task small enough to justify going below luna-medium. gpt-5.6-terra also exists but is dominated — same ~1595 Elo ceiling as luna at ~3x the cost; never pick it.)

How to apply:
- These are defaults, not limits. You have standing permission to override them: if a cheaper model's output doesn't meet the bar, rerun or redo the work with a smarter model without asking. Judge the output, not the price tag. Escalating costs less than shipping mediocre work. 
- Cost is a tie-breaker only; when axes conflict for anything that ships, intelligence > taste › cost. 
- Bulk/mechanical work (clear-spec implementation, data analysis, migrations): gpt-5.6-luna at medium - it's effectively free and fast.
- Highly complex codex dispatches (gnarly cross-cutting refactors, deep root-cause hunts, algorithmic work): gpt-5.6-sol — sparingly; it's the next-gen model, not the workhorse. Ladder: luna-medium → luna-high → sol. Skip luna-xhigh for ceiling-bound problems: luna saturates ~1595 Elo (GDPval-AA v2) right where sol's curve keeps climbing (to ~1755 at ~$800/task) — if luna-high isn't cutting it, more luna effort buys a plateau; jump to sol. Treat sol as a strong collaborator, not an oracle: cross-vendor benchmark deltas are gamed, sol's output gets the same review/verify pass as anyone's, and the premium model keeps final judgment.
- Anything user-facing (UI, copy, API design) needs taste ≥ 7. 
- Reviews of plans/implementations: fable-5 or opus-4.8, optionally luna as an extra independent perspective.
- Never use Haiku.
- Mechanics: codex models (gpt-5.6-luna, gpt-5.6-sol) are only reachable through the Codex CLI - 'codex exec / "codex review". My ~/.codex/config.toml defaults to gpt-5.6-sol (my interactive pick) — dispatches must pass the model explicitly: `-m gpt-5.6-luna` for normal work, bare/`-m gpt-5.6-sol` only when the task earns it. Use the codex-implementation, codex-review, and codex-computer-use skills; for work they don't cover (investigation, data analysis), run codex exec -s read-only directly with a self-contained prompt.
- Claude models (sonnet-5, opus-4.8, fable-5) run via the Agent/Workflow model parameter. 

Using codex models inside workflows and subagents:
- Direct dispatch first: from the main session, don't spawn a wrapper — run `codex exec` yourself via Bash with `run_in_background: true` and keep planning or validating while it runs. Backgrounding is safe only from the main session (harness-tracked); inside a wrapper agent, codex must run foreground or the child dies when the wrapper exits.
- Wrappers are only for Workflow scripts, where agent() is the sole primitive. The wrapper is pure plumbing: spawn `model: 'sonnet', effort: 'low'`, put the complete, final `codex exec …` command in its prompt (the main agent writes it — see spec-before-code), and instruct it to run that exact command and return codex's stdout verbatim. The wrapper must not compose or rewrite the codex prompt, and must not add its own analysis, edits, or commentary on top of codex's work.
- Spec before code: before dispatching any implementation work, write a spec — objective, constraints, acceptance criteria (the exact test command that must pass), and what not to touch. For frontend work the spec also carries the design intent. The spec is the body of the codex prompt.
- The codex prompt must be fully self-contained: codex sees nothing of the parent conversation, so include absolute file paths, relevant context, constraints, and explicit acceptance criteria in the prompt itself.
- Parallel fan-out: independent codex tasks run concurrently — multiple background Bash dispatches from the main session, pipeline()/parallel() over wrappers in workflows — never one at a time.
- Reasoning effort: luna at medium is the floor and the default — it matches what 5.5-xhigh delivered, so never go below it. Raise luna to high/xhigh for cross-cutting multi-file work before reaching for sol. Note `-m` does NOT inherit effort overrides from config: pass `-c model_reasoning_effort=...` explicitly whenever you want something other than medium, and confirm the `reasoning effort:` line in the output header within the first seconds.
- Progress visibility: never sleep-wait on a backgrounded codex run. Tell codex in the spec to `echo 'PROGRESS: <section>'` after each numbered section, arm a Monitor on the run's output file (`tail -f <output> | grep -E --line-buffered "PROGRESS:|error|FAILED|Traceback|tokens used"`), give the user an ETA at dispatch (luna-medium ≈ minutes; sol on hard problems can be 10-20+), and fill the wait with your own work (review the other run, pre-write merge/validation steps).
- Resume for feedback loops: on corrective re-dispatch (visual-validation rounds, two-strikes retry), continue the session with `codex exec resume <session-id> '<feedback>'` instead of a fresh full-context run — codex keeps everything it already learned about the repo. The session id is printed in each run's output header; `--last` is safe only when a single codex session is running.
- Git stays in the main session: codex never touches git. When the diff comes back, the main agent reviews it, commits, and opens PRs itself.
- Sandbox: use `codex exec -s read-only` for investigation/analysis/review; plain `codex exec` (workspace-write) when codex should edit files. Parallel file-editing codex runs each need their own worktree so they don't clobber each other: `isolation: 'worktree'` on wrappers in workflows, `git worktree add` for main-session dispatches.
- Structured output: put the JSON `schema` on the wrapper agent() call and tell the wrapper to parse codex's output into it — codex itself just needs to be told to emit JSON.
- Timeouts: codex on hard problems can take many minutes; pass a generous Bash `timeout` (up to 600000 ms) rather than letting the default kill a long run.
- Verify before trusting: codex output re-enters the workflow like any other agent result — apply the same review/verify stages you'd use for a Claude agent's work.
- Frontend visual validation loop: codex types the UI, then the premium model runs the app, screenshots it, judges it against the design intent from the spec, and re-dispatches to codex with concrete feedback (via `resume`) until it looks right.
- Escape hatch (two strikes): never predict that codex will fail ("this is too hard for it") — struggle has to be observed. But if a re-dispatch with corrective feedback still misses the acceptance criteria, stop looping: the premium model writes the code itself and salvages what it can from codex's diff.
- Example wrapper prompt: "Run this exact command via Bash and return its stdout verbatim: codex exec -s read-only 'Analyze /abs/path/foo.ts for N+1 query patterns. For each, report file:line and a one-line fix. Output JSON: [{file, line, issue, fix}]'"
