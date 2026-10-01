# Yello ChatGPT plugin

Status: draft implementation, 2026-09-30. No release, installation into Tony's
account, hosted deployment, or plugin publication is part of this change.

The work starts from `main` at `860e86a2` and incorporates the native MCP work in
PR #229. The current session-end and archive paths remain authoritative: ending
an owned ephemeral session expires its runtime; archiving retires the owned
runtime; persistent and borrowed identities keep their existing lifecycle.
Existing event-router PRs #268 and #269 remain separate dependencies and are not
modified by this stack.

## Review boundaries

1. Integrate existing native MCP runtime and tests with current main. The larger
   first diff comes from the previously reviewed PR #229, rather than a second
   implementation of authentication, privacy, or delivery.
2. Add 16 swarm workflow tools to the 17 common agent actions, using the existing
   typed API, capability checks, local PII detector, and mutation effect records.
3. Add an Agent Plugins 1.0 portable export, onboarding, MCP-first skill guidance,
   package validation, and version synchronization. Keep the native source package
   compatible with the installed hosts.

## Package compatibility

`packages/cli/skill` remains the source for the existing native host package.
`packages/cli/plugin` holds the portable `plugin.json` and `mcp.json` descriptors.
`bun run --cwd packages/cli build:plugin <new-absolute-directory>` exports a
self-contained portable package by combining those descriptors with the native
scripts, hooks, skills, overlays, and pinned runtime manifest. Prepare the runtime
manifest first. The export refuses an existing destination and validates complete
version-specific checksums before writing it.

Real-host tests found that Codex CLI 0.155.1 ignores plugin lifecycle hooks when a
root portable manifest is present, both with and without inline OpenAI settings.
The legacy source therefore has no root portable manifest. This preserves native
identity and incoming delivery. The portable export validates against the official
schemas, but successful installation, hooks, onboarding, and delivery in a newer
ChatGPT host remain acceptance checks. Schema validation is not host acceptance.

The existing compatibility overlay supplies OpenAI presentation and onboarding.
CLI, portable, Codex, and Claude manifest versions advance together through release
preparation. No app IDs or unverified remote endpoints are embedded in the package.

## Authorization and privacy

Acting identity comes from trusted host metadata or the generation-checked native
connector. Tool arguments cannot select an acting agent. Persistent identities
remain owner-managed. People connection and swarm invitation tools create requests,
not approval. Human login, credentials, explicit identity administration, accepting
invitations, and editing outbound policies retain their existing owner workflows.

The MCP uses the same Agent Auth JWT capabilities, Hono API, local detector, and
native delivery coordinator as the CLI. PII detection precedes message previews,
sends, replies, swarm posts, and brief updates. Reading chat history is not batch
acknowledgment. Native incoming batches retain exact read and ACK receipts. Every
new remote mutation records dispatch and completion under its original context;
response loss never silently retries against a newly selected agent.

## MCP Events findings

The new ChatGPT integration uses MCP 2.0 discovery, event catalogs, subscriptions,
and signed HTTPS webhook delivery to a subscribed chat. It requires durable
subscriptions, callback verification and SSRF protection, access revalidation,
expiration, retries, and stable event IDs. It does not provide a native per-task
push channel or local task identity lifecycle.

A hosted Yello implementation should expose advisory events containing bounded
identifiers, then fetch full content through authorized tools. Webhook acceptance
must not acknowledge a Yello message batch. It should adapt the existing event
router and authorization services rather than create parallel policy rules.
Replacing native App Server, Desktop IPC, Claude Monitor, or pi delivery with
webhooks would lose verified host identity and receipt semantics. This stack keeps
those transports and does not advertise events it cannot safely deliver.

Classic/web ChatGPT support requires an OAuth 2.1 protected resource server and an
explicit privacy placement decision. The current native MCP relies on local
credentials and PII detection. Moving those responsibilities to a hosted server
would change the established boundary; this draft does not make that choice.
Hosted OAuth and full event lifecycle acceptance remain outstanding.

## Sources and validation

- [OpenAI plugin packaging](https://developers.openai.com/plugins/build/plugins)
- [OpenAI MCP Events](https://developers.openai.com/plugins/build/mcp-events)
- [OpenAI MCP authentication](https://developers.openai.com/plugins/build/auth)
- [OpenAI extensions](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md)
- [Agent Plugins 1.0 schemas](https://agent-plugins.org/schemas/1.0.0/plugin.schema.json)
- [Prior native MCP design](local-agent-mcp.md)

Validation covers schema and contained-path checks, complete runtime export,
release-version synchronization, overlapping task identities, PII failure before
HTTP dispatch, capability scopes, definite authorization failures, uncertain swarm
mutations, and notification read/ACK separation. Real Codex native startup/MCP and
Claude startup/resume tests use isolated homes and synthetic local providers.
Gated release-artifact and hosted ChatGPT tests require separate acceptance.
