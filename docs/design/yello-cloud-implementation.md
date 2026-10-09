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

## Live probe (2026-10-09 22:57 UTC)

- Deployed source: `f118c88dda4b7b67dc96245fe7428b82b0a7d8d3`.
  Railway deployment `117b188c-040a-4627-98da-a2de1bc94b85` succeeded.
  Source artifact manifest SHA-256:
  `177cb16a752f4c5e0c785efde650e9679a2a3e7f3658947dbdf87b548397d766`.
- Public routing targets the service's actual `PORT=8080`. The initially
  configured domain port `3000` returned 502 despite healthy private readiness;
  correcting the target port restored the HTTPS route.
- HTTPS `/api/ready`, resource metadata, both issuer discovery paths, and JWKS
  return 200. Unauthenticated `/mcp` returns 401 JSON with the protected-resource
  metadata challenge. Resource and issuer use the isolated hostname consistently.
- Created private [Yello Cloud Probe 0.1.0](https://chatgpt.com/plugins/plugins_6ac9711f538481918de5988df777254f),
  release `pluginrel_6ac9711ff8488191964597a52365ae3b`.
  Archive SHA-256: `4f0c43ffc918051c4923d3818941b9ca572b3d53f6e2b18f161e6520f8d8a892`.
  It retains the Yello icon and has no native hooks or credentials.
- Real OpenAI OAuth, conversation correlation, subscription, and callback receipts
  remain pending. Creating the plugin and passing protocol checks do not close the
  host gate or implement the final per-chat feature.
- All five current-commit GitHub checks pass: hosted source OAuth/Events, pinned
  detector privacy, quality/build, change detection, and native CLI E2E.
- OpenAI's web Personal directory labels the archive-based probe (and existing
  Yello Cloud package) as desktop-only. The web Work picker therefore does not
  expose that package. Following the documented Add custom MCP server workflow
  for the same isolated resource; cloud package availability remains a separate
  host observation to resolve. No shared-agent fallback has been introduced.
- The owner approved the private custom-MCP connection with only `profile:read`,
  `events:subscribe`, `yello:events`, and `offline_access`. OpenAI began the real
  authorization redirect, and the synthetic owner signed in successfully. Consent
  is pending; no OAuth or tool acceptance is claimed yet.
- The GPT-6.1 Sol adversarial review found a fixture gap: the fresh owner had no
  agent and no gateway, so consent could not create or select one. The guarded
  seed now provisions one private persistent delegated probe actor using the
  existing encrypted-key machinery. It grants no capabilities before owner
  consent. Concurrent seed retries preserve identity; a surviving revoked actor
  requires inspection instead of automatic replacement. Native PostgreSQL OAuth
  verification passes all 47 cases, including both new fixture checks.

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
