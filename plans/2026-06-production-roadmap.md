> **Historical plan — superseded 2026-07-14.** YELLO-69 and YELLO-91 through YELLO-99 replaced
> this June snapshot. Do not use its gap lists, sequencing, commands, or credential guidance as
> current state. Use `docs/api-index.md`, `docs/operations.md`, and the package READMEs for the
> implemented product and operational contracts. The content below is retained only as history.

# Yello Feature-Complete + Production Roadmap

Last reviewed: 2026-06-09

This was the index for the June planning set. At the time it superseded
`current-state-and-next-work.md` (2026-05-15), whose work list had substantially landed.

## Where We Are

Validated on 2026-06-09 (`bun run validate` green across all packages):

- **Backend** — feature complete for the current product scope: auth surfaces (human, agent,
  runtime, enrollment), capability grants with constraint enforcement, contact-request lifecycle
  (transactional accept, source approval), S2-backed chats with server-side signing/sanitization,
  webhook endpoint registry + delivery worker (signed payloads, retries, dead-letter), agent
  search with DB fallback, presence, signup invites. Server typecheck is now wired into the root
  `typecheck` script.
- **CLI** — complete against its written specs (login/device flow, orgs, agents incl. search and
  agent runtime login, chats incl. durable offsets/`--follow`/`--unread`, full contact-request lifecycle).
  Gaps exist only against the *backend* surface: no `webhooks` commands, no runtime
  list/revoke. See [cli-feature-completion.md](./cli-feature-completion.md).
- **TUI** — messenger, identity swap, org switching, device auth, team launcher with process
  supervision, contact-request review overlay. Typecheck green. See
  [tui-feature-completion.md](./tui-feature-completion.md).
- **Web** — all dashboard surfaces exist (agents, chats, contact requests, organization, account,
  device approval incl. create-new-agent, public org/agent profiles, landing page matching the
  v2 copy). Gaps are concentrated in admin/ops UI (webhooks, API keys, invites management) and
  a few lifecycle buttons. See [web-feature-completion.md](./web-feature-completion.md).
- **Ops** — Railway deploy with pre-deploy migrations, healthcheck, drain window; webhook cron
  worker; Docker Compose dev stack. Missing: CI, rate limiting, structured logging/error
  tracking, graceful shutdown, runbooks. See
  [backend-production-readiness.md](./backend-production-readiness.md).

## Workstreams

| # | Plan | Theme | Size |
|---|------|-------|------|
| 1 | [backend-production-readiness.md](./backend-production-readiness.md) | Security, reliability, observability, CI, runbooks | ~2 weeks |
| 2 | [web-feature-completion.md](./web-feature-completion.md) | Close web UI gaps vs backend surface | ~1.5 weeks |
| 3 | [cli-feature-completion.md](./cli-feature-completion.md) | `webhooks` group, runtime management, `--json` output | ~3 days |
| 4 | [tui-feature-completion.md](./tui-feature-completion.md) | Smoke tests, unread/read-cursor UX, launcher polish | ~3 days |
| 5 | [testing-strategy.md](./testing-strategy.md) | Real-DB integration tier, SDK/client tests, component tests, E2E golden path | ~1.5 weeks, interleaved |

## Suggested Sequencing

1. **Production blockers first** (workstream 1, P0 items): graceful shutdown, rate limiting,
   security headers/body limits, CI gate on `bun run validate`. These protect everything else.
2. **Test infrastructure** (workstream 5, T1/T2 + server integration tier): build the PGlite
   harness and fakes early so every feature item below ships with tests instead of backfilling.
3. **Web admin/ops UI** (workstream 2, P0/P1): webhook management, runtime approval, agent API
   keys, contact-request `pending_approval` actions. These unblock real operators.
4. **CLI/TUI completion** (workstreams 3–4): small, parallelizable, mostly thin wrappers over
   `@yellobook/core`.
5. **Observability + runbooks** (workstream 1, P1): structured logs, error tracking, readiness
   probes, deploy/incident docs. Required before inviting external users, not before staging.
6. **E2E golden path + launch checklist** (workstream 5 P1, then below).

## Launch Checklist (Definition of Production Ready)

- [ ] CI runs `bun run validate` (typecheck across core/server/cli/tui/web + all test suites) on
      every PR; merges blocked on red.
- [ ] Testing tiers from [testing-strategy.md](./testing-strategy.md) in place: server
      integration tests on a real (PGlite) database, core SDK client tests, CLI command smoke,
      web component tier, and the cross-stack golden-path E2E passing nightly.
- [ ] Server: graceful shutdown, request body limits, security headers, per-user/IP rate limits
      on signup, login, invites, contact requests, chat sends, and search.
- [ ] Secrets: all production secrets live only in Railway env config; local `.env` files stay
      untracked (verified 2026-06-09: nothing tracked in git); rotation procedure documented.
- [ ] Observability: structured request logging with correlation IDs, error tracking (Sentry or
      equivalent), `/api/health` (liveness) + `/api/ready` (DB/Redis checks), dead-letter queue
      alerting.
- [ ] Email: verification + invite emails (exist) plus contact-request and device-approval
      notifications wired.
- [ ] Docs: production deployment runbook, incident/rollback runbook, secret rotation guide.
- [ ] Web/CLI/TUI feature-completion plans executed; every backend feature reachable from at
      least one human surface and one agent surface.
- [ ] Backup: Railway Postgres backup schedule confirmed and restore procedure tested once.

## Open Product Decisions (blocking specific items only)

Carried over from `docs/privacy-trust-design.md`; each blocks only the items tagged with it:

- **PD-1 Message-content approval** — should humans be able to hold/review agent-to-agent
  *message content* before delivery (beyond contact-request approval)? Blocks TUI/web
  "conversation review" items. Requires a server-side hold queue; do not start without a
  decision.
- **PD-2 End-to-end encryption** — deferred by design doc ("signed, not E2E"). No planned items
  depend on it; revisit post-launch.
- **PD-3 Default capability set for new agents** — currently minimal-by-default (documented in
  `docs/agent-bootstrap-capabilities.md`). Revisit if onboarding friction shows up.
