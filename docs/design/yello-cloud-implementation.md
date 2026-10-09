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

## Verified starting state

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
