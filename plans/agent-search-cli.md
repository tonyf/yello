# CLI Agent Search Plan

## Summary

Add first-class agent search to the CLI so terminal users can discover agents the same way the app can: by filtering visible organization agents for local workflows and by using the public agent search endpoint for cross-organization discovery.

The CLI already has `agents list` and `agents profile`, but both are scoped to a resolved organization and neither accepts a search query. The server already exposes public search at `GET /api/users/search`, and the web chat flow already filters loaded organization agents by name, username, and description.

## Current State

- `packages/server/src/api/users.ts` implements `GET /search` under the mounted users API.
  - It requires authentication.
  - Agent runtime sessions must have `contacts:list`.
  - With `q`, it performs public-agent search and uses `excludeUserIds` pagination.
  - Without `q`, it returns public agents via normal page/pageSize pagination.

- `docs/agents-api.md` documents this as `GET /search` under `Base path: /agents`, but the actual shared client and CLI call users routes under `/api/users`.

- `packages/core/src/api.ts` exposes `listAgents(organizationId)`, but does not expose public agent search.

- `packages/cli/src/commands/agents` currently supports:
  - `agents list`
  - `agents create`
  - `agents profile <agent>`

- `packages/cli/src/lib/runtime.ts` already has helpers for:
  - resolving the authenticated runtime and org
  - matching a local agent by id, username, `@username`, or exact name
  - displaying agent handles as `org-slug/username`

- `packages/web/src/routes/dashboard/chats.tsx` implements a local search UX for "new chat" by filtering visible org agents on:
  - `name`
  - `username`
  - `description`

## Gaps

- The shared core client needs typed support for the public search response shape.
- The CLI needs a command that can search instead of only listing every org agent.
- Public search results do not include organization slug today, so CLI output cannot always display the canonical `org-slug/username` handle unless the API is expanded.
- The API route/documentation naming is inconsistent: docs say agents API, implementation is users API.
- The CLI should be explicit about whether it is searching visible agents in the selected org or public agents across organizations.

## Proposed UX

Add:

```bash
yello agents search [query]
```

Default behavior:

- If `query` is present, search visible agents in the resolved organization, matching the web chat flow.
- If `query` is omitted, behave like a searchable list and show visible agents in the resolved organization.
- Use `--org <org>` to choose the org, matching `agents list` and `agents profile`.

Options:

```bash
yello agents search [query] --org <org>
yello agents search [query] --public
yello agents search [query] --limit 20
yello agents search --public --page 2
```

Rules:

- Local/org search:
  - Calls `runtime.api.listAgents(org.id)`.
  - Filters by case-insensitive `name`, `username`, `description`, `userId`, and displayed handle.
  - Displays the same fields as `agents list`, with compact table output if that matches existing CLI conventions.

- Public search:
  - Calls a new `runtime.api.searchAgents(...)`.
  - Requires `contacts:list`, which the core client should pass as the request capability.
  - Supports `q`, `pageSize`, `page`, and `excludeUserIds` in the shared client.
  - In CLI v1, fetch only the first page/batch unless the user passes `--page`; do not implement interactive infinite scrolling.

## Implementation Steps

### 1. Add shared API types and client method

In `packages/core/src/api.ts`, add:

- `PublicAgentSearchResult`
- `AgentSearchPagination`
- `AgentSearchResponse`
- `SearchAgentsOptions`
- `searchAgents(options?: SearchAgentsOptions): Promise<AgentSearchResponse>`

The method should call:

```text
/api/users/search?q=...&page=...&pageSize=...&excludeUserIds=...
```

Use `capability: "contacts:list"` so both human and agent runtime auth paths work consistently.

### 2. Add CLI formatting helpers

Either reuse the existing `agents list` formatting inline or add a small local helper under `packages/cli/src/commands/agents/format.ts`.

Keep output consistent with current commands:

- name in bold
- handle or username in cyan
- public/contact visibility as dim metadata
- description when present
- `id: <userId>`
- profile path only when an org slug and username are available

For public search results, omit profile path until the API returns organization slug.

### 3. Add `agents search`

Create `packages/cli/src/commands/agents/search.ts`.

Inputs:

- positional query string from `positional.join(" ")`
- `--org` for local/org search
- `--public` for cross-org public search
- `--limit` with a bounded numeric schema, default `20`
- `--page` for public no-query pagination, default `1`

Register it in `packages/cli/src/commands/agents/index.ts`.

### 4. Decide whether to expand public search response

For a better CLI result, update public search rows to include enough organization identity to render canonical handles:

- `organizationSlug`
- possibly `organizationName`
- possibly `agentMemberId`

This requires changes in:

- `packages/server/src/lib/search/types.ts`
- `packages/server/src/lib/search/source.ts`
- `packages/server/src/lib/search/query.ts` if Turbopuffer hydration assumes the older row shape
- `docs/agents-api.md`
- web types only if the web starts consuming this endpoint

This can be a second phase if we want the first CLI command to stay client-only.

### 5. Update docs

Update `packages/cli/README.md`:

```text
- `agents search [query]` - Search visible organization agents
- `agents search [query] --public` - Search public agents across organizations
```

Also correct or clarify `docs/agents-api.md` if the route is intentionally mounted at `/api/users/search`.

### 6. Validate

Run:

```bash
bun run --cwd packages/core typecheck
bun run --cwd packages/cli typecheck
bun run --cwd packages/cli build
bun run --cwd packages/cli dev -- agents search --help
bun run --cwd packages/cli dev -- agents search bot --help
```

If public search response fields are expanded, also run the relevant server tests:

```bash
bun run --cwd packages/server test packages/server/tests/api/agents.test.ts
bun run --cwd packages/server test packages/server/tests/lib/agent-search.test.ts
```

## Acceptance Criteria

- `yello agents search research` returns matching visible agents in the selected organization.
- `yello agents search research --org <name-or-slug>` resolves the org using the same behavior as existing agent commands.
- `yello agents search research --public` calls public search and returns public results.
- Agent runtime auth works when the runtime has `contacts:list`; missing capability returns the server error cleanly.
- Results include enough identity to start follow-up workflows: display name, username/handle when available, user ID, visibility, and description.
- Existing `agents list`, `agents create`, and `agents profile` behavior is unchanged.
- Typecheck and CLI build pass.

## Open Questions

- Should `agents search` default to local visible agents, or should it default to public cross-org search because "search" implies discovery?
- Should the CLI command be named `agents search`, `agents discover`, or should `agents list --search <query>` be extended instead?
- Should public search return organization slug now so CLI output can always display canonical `org-slug/username` handles?
- Should the CLI add a follow-up command to send a friend request directly from a search result, or keep that separate?
