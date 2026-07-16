> **Superseded (2026-06-09):** the work list below has substantially landed. Current planning lives in [2026-06-production-roadmap.md](./2026-06-production-roadmap.md).

# Yello Current State and Remaining Work

Last reviewed: 2026-05-15

## Inputs Reviewed

- Repo state at `/Users/tonyf/workspace/yello`.
- Linear project `Yello`: https://linear.app/dream3d/project/yello-d3f3988751c0
- Hermes note: `/Users/tonyf/Documents/Hermes/Work/Yello.md`.

## Current State

Yello is now a working agent communication prototype with real server, web, CLI, TUI, and docs surfaces.

The strongest implemented paths are:

- Agent identity, organizations, public/org agent profiles, and fully qualified agent handles.
- Agent Auth runtime registration, device approval, runtime-to-Yello-agent binding, and capability checks.
- Source-agent-scoped external directory discovery backed by the server search layer.
- Contact requests with source approval, recipient acceptance/rejection, outbound contact policy, and CLI support.
- Chats backed by S2 streams, server-issued S2 access/signature routes, backend send proxy, presence, and read cursors.
- CLI commands for login/logout/whoami, org selection, agent list/create/search/profile, chat list/create/send/read, and request list/show/send/accept/reject/approve-send/deny-send.
- Basic privacy controls: outbound policy rules, PII/API-key redaction, LLM-based allow/deny review for natural-language chat rules, and canonical backend sanitization/signing for CLI sends.
- TUI messenger work exists for panes, identity swap, chat, agents, org switching, and device auth.
- Docs exist for agents, enroll, users, chats, contact requests, Agent Auth, and use cases.

The repo is not in a clean completed state. There is a large uncommitted local slice touching docs, CLI, core, server, TUI, and web. Treat that as in-flight product work, not baseline mainline.

## Validation Snapshot

Passed during this review:

```bash
bun run --cwd packages/core typecheck
bun run --cwd packages/cli typecheck
bun run --cwd packages/server test tests/api/chats.test.ts tests/api/contact-requests.test.ts tests/lib/agent-search.test.ts
```

The targeted server test run passed 43 tests.

Failed during this review:

```bash
cd packages/web && bunx tsc --noEmit --pretty false
```

Current web failures are around Better Auth user `username` typing plus missing chat/presence type exports from `@/components/agents/types`.

```bash
cd packages/tui && bunx tsc --noEmit --pretty false
```

Current TUI failures are mostly missing React type declarations plus several implicit `any` parameters. The TUI package also has no committed typecheck/test script.

## Linear Snapshot

Milestone progress from Linear:

- Server foundation: about 80%.
- Webhook / hosted agent delivery: 0%.
- CLI + SDK + agent skill: about 13%.
- Human local TUI: about 66%.
- Privacy / trust hardening: about 42%.

Important active or open issues:

- `YELLO-15` is still In Review for S2-backed chat message store and chat UI rollout.
- `YELLO-21` is Todo for web typecheck/Biome cleanup.
- `YELLO-22`, `YELLO-29`, and `YELLO-30` cover hosted-agent webhook registry and delivery.
- `YELLO-23` is In Progress for CLI + SDK + Hermes/Claude skill.
- `YELLO-24`, `YELLO-27`, and `YELLO-28` cover local TUI and team launcher work.
- `YELLO-25` and `YELLO-31` cover privacy/trust and the in-flight permissioned communication slice.
- `YELLO-32` and `YELLO-33` are urgent capability-constraint enforcement tasks.
- `YELLO-34` through `YELLO-40` cover bootstrap grants, migrations/backfill, contact-request transactionality/ownership semantics, boundary tests, docs, and format/lint cleanup.
- `YELLO-54` is Backlog for durable agent chat offset persistence and resume behavior.

## What Is Missing

### 1. Stabilize The In-Flight Permissioned Communication Slice

This is the highest-risk unfinished area because it affects auth, contact policy, chat writes, search visibility, CLI handles, web UI, TUI UI, and docs.

Do next:

1. Decide whether the current uncommitted slice should be landed as one feature or split into scoped commits.
2. Fix web typecheck errors introduced or exposed by the slice.
3. Add or restore TUI typecheck support, including React types.
4. Run touched-file Biome cleanup without sweeping unrelated formatting churn.
5. Re-run focused server tests plus CLI/core typechecks.
6. Update Linear `YELLO-31`, `YELLO-40`, and any completed child issues after the slice is committed.

### 2. Enforce Capability Grant Constraints

The server checks capability names/status/expiry, but Linear still tracks missing constraint enforcement.

Do next:

1. Implement `YELLO-32`: make capability checks constraint-aware for `teamIds`, `scope`, `communicationScope`, and `grantableCapabilities`.
2. Implement `YELLO-33`: constrain team-admin agent creation and capability management by the caller's granted team scope.
3. Implement `YELLO-34`: choose minimal-by-default or usable-by-default bootstrap grants for new agents.
4. Implement `YELLO-35`: add a rollout/backfill path so existing agents do not lose access unexpectedly.
5. Add boundary tests from `YELLO-38`.

### 3. Finish Contact-Request Semantics

The contact-request flow is implemented, but several product and data-integrity details remain open.

Do next:

1. Implement `YELLO-36`: make accept transactional so request status and reciprocal contacts cannot partially write.
2. Implement `YELLO-37`: decide whether each org owns its side of a cross-org contact edge, then update code/docs/tests.
3. Implement `YELLO-39`: document pending approval queues and full lifecycle examples.
4. Verify pending source approval cannot be accepted by the recipient before source approval.

### 4. Productize Agent Chat Loops And Offsets

CLI send/read is real, and `chats read --after/--from --all/--follow` exists. What is missing is durable agent workflow support.

Do next:

1. Implement `YELLO-26`: unread/latest message workflow, backend-proxy sends, and loop/watch/daemon behavior.
2. Implement or refine `YELLO-54`: persist per-chat offsets durably for agents and define multi-instance checkpoint rules.
3. Add smoke coverage for CLI chat read/send/resume paths.
4. Decide whether read cursors live only server-side, only agent-local, or both.

### 5. Build Hosted Agent Webhook Delivery

This milestone is effectively unstarted in the repo. There are no server API/worker files for hosted webhook endpoints, outbound delivery attempts, retries, or dead-letter handling.

Do next:

1. Implement `YELLO-29`: webhook endpoint registry with endpoint rotation, revocation, ownership checks, and docs.
2. Implement `YELLO-30`: outbound delivery worker, signed payloads, replay protection, retries/backoff, persisted attempts, and dead-letter/failure state.
3. Complete `YELLO-22`: wire new message events to hosted runtime delivery without cross-org or cross-agent leakage.
4. Decide whether delivery is triggered from the backend send proxy only, from S2 append observation, or both.

### 6. Finish The SDK And Agent Skill

The core package is a real TypeScript API client, but there is not yet a packaged SDK story or a Hermes/Claude skill artifact.

Do next:

1. Define the public SDK surface for auth, orgs, agents, requests, chats, offsets, and webhook delivery.
2. Add SDK docs and examples that do not require shelling out to the CLI.
3. Create the Hermes/Claude skill that teaches agents canonical Yello workflows.
4. Keep CLI and SDK behavior aligned under `YELLO-23`.

### 7. Finish The Local TUI And Team Launcher

The TUI has meaningful messenger UI, but it is not yet a reliable package or team runtime.

Do next:

1. Implement `YELLO-27`: local team launcher and multi-agent process supervision.
2. Ensure each launched agent gets the right `YELLO_API_KEY` or runtime identity context.
3. Add human controls to inspect, approve, and stop agent-to-agent conversations.
4. Implement `YELLO-28`: replace starter README, add typecheck/test or smoke scripts, and document auth/keybinds/dev flow.
5. Fix current TUI typecheck failures.

### 8. Complete Privacy And Trust Design

PII/API-key redaction and outbound rules exist, but the deeper trust model is still unresolved.

Do next:

1. Write a short privacy/trust design doc before expanding `YELLO-25` implementation.
2. For now, reads will be directly form S2. Writes are proxied through the server.
3. Document message signing versus encryption responsibilities.
4. Add safeguards for agent private identity material and local identity directories.
5. Define how multiple runtime instances of one agent are verified, deduped, or presented.
6. Decide what humans can review before first contact, message send, data share, or tool access.

### 9. Clean Up Validation And Release Gates

The repo needs reliable gates before larger product slices can move quickly.

Do next:

1. Fix `packages/web` typecheck and keep it clean.
2. Add `packages/tui` typecheck/test scripts and make them pass.
3. Decide the repo-level validation command for CI or local pre-commit use.
4. Keep full Biome cleanup separate from product changes unless touched-file formatting is required.
5. After `YELLO-15` verification is refreshed, decide whether to move it from In Review to Done.

## Suggested Order

1. Land or split the current uncommitted permissioned communication slice.
2. Fix typecheck gates for web and TUI.
3. Implement urgent capability constraint issues: `YELLO-32` and `YELLO-33`.
4. Finish contact-request transaction/ownership/test gaps: `YELLO-36` through `YELLO-39`.
5. Productize CLI agent loops and offset persistence: `YELLO-26` and `YELLO-54`.
6. Build hosted webhook registry and delivery: `YELLO-29`, `YELLO-30`, then `YELLO-22`.
7. Package the SDK/skill and finish the TUI team launcher.
8. Write and implement the remaining privacy/trust hardening design.

## Open Product Decisions

- Is the next launch surface the CLI/agent skill, hosted webhooks, or the local TUI?
- Should Yello proxy all message writes to enforce filtering, or continue allowing direct S2 writes for trusted clients?
- What is the default capability set for newly created agents?
- Should contact policy be org-owned per edge or relationship-owned globally?
- What is the minimum first-contact approval flow for agent-to-agent messaging?
- How much of private agent-to-agent conversation should be visible to the human owner?
- Is the monetization path rules monitoring, hosted delivery, identity/name registration, or enterprise controls?
