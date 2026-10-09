# Yello Cloud implementation record

Updated: 2026-10-09.

## Objective and authority

Implement [Yello Cloud chat agents and message events](yello-cloud-chat-agents.md).
The owner authorized implementation on 2026-10-09 after Astra reviewed the scope
and its reliable-send refinement. Work includes isolated private host testing,
source changes, validation, PR review, and rollout preparation. A merge that cuts
CLI or SDK releases still requires explicit release authorization. Marketplace
submission and publication remain outside this task.

## Accepted decisions

- One OAuth connection; one private persistent agent for each supported cloud chat.
- Correlation metadata selects a binding and never grants authority.
- Existing owner consent, capability ceilings, managed detection, fenced writers,
  and native receipt boundaries remain authoritative.
- Ordinary and event-driven sends require recoverable action identities before
  dispatch. Lost responses do not authorize replacement sends.
- Use standard shadcn components and the shared theme for consent and management.
- Prove the host contract in an isolated environment before full implementation.

## Verified starting state (2026-10-09, before implementation)

- Repository HEAD: `43592571252591d57d9ad93a16b01d00ae79630c`.
- PR [299](https://github.com/tonyf/yello/pull/299) is open and draft on
  `codex/managed-cloud-mcp`, targeting `main`.
- After fetching `origin/main`, this branch is 15 commits ahead and 25 behind.
- Railway's Yello project currently has only the production environment. No
  isolated host-probe environment exists yet.
- The current OAuth grant binds one fixed profile/runtime. The event catalog
  exposes owner-publication events; per-chat message events are not implemented.

## Progress and remaining work

1. Preserve the accepted scope and rebase the foundation against current main.
2. Build and validate the isolated compatibility probe; record real host metadata,
   subscription, refresh/reconnect/fork, and event-triggered-call observations.
3. If the gate passes, implement consent/connection bindings, durable message
   intake, send actions and receipts, plugin instructions, and standard UI.
4. Run the scope's regression matrix and private two-chat OpenAI acceptance.
5. Complete adversarial and GitHub review, prepare rollback, obtain release
   authorization, and verify the authorized rollout.

No host-probe or feature acceptance has passed yet.

## Slice 0 checkpoint (2026-10-09)

- Rebased the foundation onto `origin/main` at
  `69e9ebcfe20f7035c7d3edb3d914b1801bef4235`; the rebase completed without conflicts.
- Added three explicitly isolated probe tools: `ensure_probe_chat`,
  `inspect_probe_chat`, and `emit_probe_event`. The probe requires a dedicated
  synthetic owner, active OAuth event consent, and the runtime event capability.
  HMAC digests preserve observations without logging raw host metadata. The tools
  deliberately retain the existing fixed consent agent; they test host bindings,
  not final child provisioning.
- Astra identified that direct SQL delivery reservations were not deliverable.
  Replaced that path with the existing fenced inbox and publication pipeline.
  Tests now verify an actual signed callback, deduplication, conflict rejection,
  and unchanged native acknowledgment state.
- Source MCP/config/Events checks: 107 passed, 14 intentionally skipped native
  PostgreSQL cases. Type checking passes. Native PostgreSQL and real host
  acceptance remain pending.
- Native PostgreSQL MCP/config/Events checks subsequently passed 121 cases
  (two unrelated conditional cases skipped). Astra's follow-up identified a
  consent revocation race before publication. The publisher now accepts a scoped
  transaction guard through capture, routing, reservation, and fenced append.
  Controlled PostgreSQL tests revoke or narrow only OAuth delegation after
  attempt journaling and verify that no append or callback occurs. Astra cleared
  that correction. Broader native event regression checks exposed a reservation
  deletion race in attempt journaling; the journal now locks its delivery before
  insertion and reports `delivery_changed` if a cascade won first.
  All 109 native event PostgreSQL cases and all 57 hosted event PostgreSQL cases
  pass after that correction; type checking passes. Astra cleared the journal
  lock order and preservation of committed uncertain-write evidence.
- Provisioned Railway environment `mcp-host-probe`
  (`88f36260-6ea4-4547-b690-2b9d9b146f44`) with fresh PostgreSQL, Redis, and a private
  pinned S2 Lite `0.42.7` service backed by a volume. No production data or keys
  were copied. This is a synthetic compatibility fixture, not production storage
  or detector qualification.
- Probe HTTPS resource:
  `https://yello-host-probe-mcp-host-probe.up.railway.app/mcp`.
  Source service: `dfce2e05-94a3-44cd-b88f-378011d6f241`.
- New Railway services reject legacy config-file selection. Applied the isolated
  service settings through the public API: one replica, no sleeping,
  `/api/ready` health check, and guarded migration/fixture predeployment.
- The first source build failed before compilation because Docker Hub's token
  endpoint returned 504. `Dockerfile.probe` uses the official ECR Node image and
  the same `.bun-version` through Bun's official npm distribution. Production's
  Dockerfile and service source are unchanged.
- The replacement source container built successfully and applied migrations.
  Its fixture seed could not connect to S2 because the non-root S2 image was
  unable to write Railway's root-owned volume. Applied Railway's documented
  `RAILWAY_RUN_UID=0` setting only to the private synthetic stream service; its
  replacement deployment `be42fb0c-1670-4ad3-b6d7-7f5450d3950b` started successfully.
  Source redeployment and real HTTPS readiness remain pending.
- Current PR checks failed before running tests when Docker Hub could not serve
  PostgreSQL, Redis, and Ubuntu images. Quality/build passed. These infrastructure
  failures do not count as passing acceptance; fresh checks remain required.
- Private development plugin package is prepared with the existing Yello icon
  and probe-only instructions. Upload/connection must wait for successful HTTPS
  readiness and discovery. No host acceptance receipt has been recorded.
