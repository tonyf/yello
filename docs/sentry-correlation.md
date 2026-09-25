# CLI and server Sentry correlation

A CLI invocation owns a `cli.command` trace. Each fetch is a separate transaction
segment in that trace, exported when the request completes. This keeps long-lived
connectors from retaining every completed request until shutdown. Yello API and authentication requests
carry `sentry-trace` and `baggage` to the configured server. The Bun/Hono Sentry
integration continues that trace. Errors remain in their existing CLI and server
projects; select both projects when exploring a trace.

Server structured logs are also sent through `Sentry.logger`. Both Sentry logs and
production JSON output include trace context. Search `runtime_agent_id` across
commands, or `request_id` for a specific request. Command names use registered
command keys, never argument values. Fetch spans record method and destination
host, not query strings, bodies, headers, or raw command arguments. Existing
error capture behavior is unchanged.

The CLI wraps native Bun fetch explicitly because the installed Sentry Bun SDK's
outbound integration uses Node's Undici instrumentation. Automatic performance and
local Bun HTTP-server tracing are excluded from the CLI; they would otherwise
instrument connector IPC and unrelated integrations. The wrapper is used by
agent and human authentication, host provisioning, revocation, and agent API
calls. Propagation is restricted to the configured origin. Traced requests return
redirect responses without following them, so headers cannot escape to another
origin. Local privacy and notification commands remain telemetry-disabled,
including when preceded by global identity/session options. Tests have no default
production DSN; an explicit test DSN can capture envelopes locally.

Tracing uses the server's existing 100% sampling policy for CLI commands too.
Hook shutdown retains its existing 1 ms flush deadline; abrupt exits and long-lived
commands may not deliver a completed command transaction. Errors and logs can
still carry its trace ID. Sentry configuration does not recover historical links:
the CLI and server must both run this instrumentation for new requests.

Completed fetch segments export while the command stays alive. Regression coverage
checks 1,500 requests retain only the open command span and preserve trace ancestry.

## Validation and rollout record

- Objective: correlate CLI failures with server errors and structured logs without
  changing agent capabilities or suppressing existing errors.
- Authorization: implementation and PR workflow approved September 21, 2026.
  Release requires a separate final approval under `AGENTS.md`.
- Local evidence: separate real CLI and Bun/Hono processes send envelopes to a
  local collector. Tests check shared trace/request IDs, runtime identity, local
  SDK signing failures, concurrent request isolation, and argument exclusion.
- Remaining: CI, independent review, release approval, and post-deployment Sentry
  ingestion verification. `Publish main` automatically releases CLI source changes
  after successful main CI, so merge is the release approval boundary.

Sources: [Sentry Hono SDK](https://sentry.io/changelog/javascript-sdk-10550-hono-sdk-is-now-stable/),
[Sentry Bun SDK initialization](https://github.com/getsentry/sentry-javascript/blob/10.75.1/packages/bun/src/sdk.ts),
[Sentry structured logs](https://docs.sentry.io/platforms/javascript/guides/bun/logs/).
