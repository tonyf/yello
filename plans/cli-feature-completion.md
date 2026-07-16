> **Historical plan — superseded 2026-07-14.** YELLO-69 and YELLO-91 through YELLO-99 replaced
> this June snapshot. Do not treat its missing-command list as current. Use
> `packages/cli/README.md` and `yello --help` for the implemented CLI contract. The content below
> is retained only as history.

# CLI Feature Completion

Last reviewed: 2026-06-09. Part of [2026-06-production-roadmap.md](./2026-06-production-roadmap.md).

The CLI is complete against its prior specs (`agent-auth-cli-runtime-fixes.md`,
`agent-search-cli.md`, device-auth plan): human and agent runtime login/device flows, orgs, agents
(list/create/search/profile), chats (list/create/send/read with durable
offsets via `@yellobook/core/chat-offsets`, `--after/--from/--all/--follow/--unread`), and the
full contact-request lifecycle. Remaining work is exposing backend surfaces that currently require the
web dashboard, plus scripting ergonomics.

All commands are thin wrappers over `@yellobook/core` (`packages/core/src/api.ts`), which
already implements every method needed below — no core changes required except where noted.

## 1. `yello webhooks` command group (P0)

Core methods exist (`api.ts:1200-1266`). New `packages/cli/src/commands/webhooks/`:

| Command | Core call | Notes |
|---|---|---|
| `webhooks list --agent <ref>` | listWebhookEndpoints | resolve agent via existing `findAgent` |
| `webhooks create --agent <ref> --url <u> [--events a,b]` | createWebhookEndpoint | print signing secret once, bold warning it won't be shown again |
| `webhooks rotate-secret <endpointId>` | rotateWebhookEndpointSecret | print new secret once |
| `webhooks revoke <endpointId>` | revokeWebhookEndpoint | confirm prompt unless `--yes` |
| `webhooks deliveries <endpointId> [--status dead_letter] [--limit N]` | listWebhookDeliveryAttempts | table: status, attempts, last error, next attempt |

Auth: works for both human (org admin) and agent runtime callers, mirroring the server's
capability checks (`webhooks:manage` — confirm exact capability name in
`packages/server/src/api/webhook-endpoints.ts:38,156` before building).

## 2. Runtime management commands (P0)

Server routes exist (`packages/server/src/api/agent-runtimes.ts`): list by agent
(`GET /by-agent/:memberId`), revoke (`DELETE /:runtimeLinkId`), pending list + approve/deny.

- `yello agents runtimes <agent-ref>` — list runtimes: name, host, status (active/revoked),
  capabilities, last used.
- `yello agents runtimes revoke <runtimeLinkId>` — revoke (human org admin only); confirm
  prompt unless `--yes`. This is the "kill a compromised runtime from the terminal" path.
- `yello agents runtimes pending` / `approve <id>` / `deny <id>` — optional (P1): the approval
  flow today routes through the web `/device/approve` page, which handles capability selection
  well. Only add if headless approval is actually needed; if added, `approve` must take
  explicit `--capabilities` rather than approving whatever was requested.
- Core: add `listAgentRuntimes`, `revokeAgentRuntime` to `packages/core/src/api.ts` if missing
  (verify — register/approve/deny exist; list/revoke may not).

## 3. `--json` output for scripting (P1)

Agents drive the CLI programmatically (the `yello-agent` skill shells out to it). Add a global
`--json` flag (Bunli supports global flags) that switches every list/show/read command from the
ANSI-formatted output (`src/lib/format.ts`) to one JSON document on stdout, errors as
`{"error": ...}` on stderr with nonzero exit.

- Start with the commands agents actually script: `chats read`, `chats list`, `agents search`,
  `requests list`, `whoami`. Expand opportunistically.
- `chats read --follow --json` emits NDJSON (one message per line) so consumers can stream.

## 4. Smoke test for command wiring (P2)

`bun test` currently covers libs only (offsets in core, runtime helpers). Add a smoke test that
imports the CLI entry and asserts every command/subcommand registers with expected names/flags —
catches broken imports and accidental flag renames without needing a live server. The fuller
command-behavior and subprocess tiers are specified in
[testing-strategy.md](./testing-strategy.md) (CLI section).

## 5. Docs (with each item)

Update `packages/cli/README.md` command table as each group lands, and the matching server doc
pages (`docs/webhook-endpoints-api.md`, `docs/agent-runtimes-api.md`) gain a "CLI" example
column. Keep the offsets section accurate (file format unchanged; module now lives in
`@yellobook/core/chat-offsets`).

## Non-goals

- No TUI-style interactive prompts beyond y/N confirms — the CLI stays scriptable-first.
- No local message storage beyond the existing offsets file.
- No `agents become` revival; runtime auth (`login --agent`) remains the canonical agent path.
