# Plan 013: Make chat side effects durably recoverable

> **Executor instructions**: Execute after plan 012. This is a cross-store reliability change: follow the fault-injection
> order exactly, do not claim distributed atomicity, and stop on a STOP condition. Update plan 013 in
> `advisor-plans/README.md` when complete unless a reviewer owns the index.
>
> **Drift check (run first)**:
> `git diff --stat 192296f..HEAD -- packages/server/src/api/chats.ts packages/server/src/lib/chat-permissions.ts packages/server/src/lib/webhook-delivery.ts packages/server/src/lib/chat-send-outbox.ts packages/server/src/db/schema.ts packages/server/drizzle packages/server/src/workers packages/server/tests/api/chats.test.ts packages/server/tests/api/chats.integration.test.ts packages/server/tests/lib/webhook-delivery.integration.test.ts docs/chats-api.md docs/operations.md`

## Status

- **Priority**: P1
- **Effort**: L
- **Risk**: HIGH
- **Depends on**: `advisor-plans/012-claim-webhook-attempts.md`
- **Category**: bug, architecture
- **Planned at**: commit `192296f`, 2026-07-12
- **Linear**: [YELLO-86](https://linear.app/dream3d/issue/YELLO-86)

## Why this matters

The send route appends the signed message to S2 and then performs reveal persistence and webhook enqueue as best-effort
database side effects. A transient failure can leave durable `[[pii:<grantId>]]` tokens with no reveal value or omit hosted
agent delivery permanently. Retrying the HTTP send is not a safe repair because it may append a duplicate. The route needs
a durable, idempotent state machine that can resume completion by chat and client message ID.

## Current state

- `packages/server/src/api/chats.ts:345-367` uses `clientMessageId ?? randomUUID()` as message ID and appends to S2.
- `packages/server/src/api/chats.ts:368-376` catches and only logs reveal persistence failure.
- `packages/server/src/api/chats.ts:377-395` catches enqueue failure and only returns error metadata.
- `packages/server/tests/api/chats.test.ts:870-946` explicitly codifies the current partial-success behavior.
- `packages/server/tests/api/chats.integration.test.ts` is the real-DB/S2-mocked exemplar for end-to-end send semantics.
- Plan 012 provides an idempotent, leased webhook-attempt pipeline. Reuse it; do not build a second delivery worker.
- S2 and PostgreSQL cannot share a transaction. The target is durable reconciliation with at-least-once steps, not a claim
  of atomic cross-store commit.

Required send-state properties:

```text
one durable intent per (chatId, authorUserId, clientMessageId)
same key + same content -> resume/return the same message
same key + different content -> conflict
reveal material is durable before S2 exposes tokens that reference it
post-append webhook enqueue is replayable and idempotent
worker crash at every boundary -> later retry converges
```

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Chat tests | `cd packages/server && bunx vitest run tests/api/chats.test.ts tests/api/chats.integration.test.ts` | exit 0 |
| Webhook integration | `cd packages/server && bunx vitest run tests/lib/webhook-delivery.integration.test.ts` | exit 0 |
| Migration tests | `cd packages/server && bunx vitest run tests/migrations/agent-ownership.test.ts` | exit 0 |
| Server typecheck | `bun run --cwd packages/server typecheck` | exit 0 |
| Touched lint | `bunx biome ci packages/server/src/api/chats.ts packages/server/src/lib/chat-permissions.ts packages/server/src/lib/webhook-delivery.ts packages/server/src/lib/chat-send-outbox.ts packages/server/tests/api/chats.test.ts packages/server/tests/api/chats.integration.test.ts` | exit 0 |
| Full gate | `bun run validate` | exit 0 |

## Scope

**In scope**:
- `packages/server/src/api/chats.ts`
- `packages/server/src/lib/chat-permissions.ts`
- `packages/server/src/lib/chat-send-outbox.ts` (create; name may differ only if repo conventions demand it)
- `packages/server/src/lib/webhook-delivery.ts`
- one narrowly scoped worker under `packages/server/src/workers/` if synchronous recovery is insufficient
- `packages/server/src/db/schema.ts` and the one fresh baseline under `packages/server/drizzle/`
- `packages/server/tests/api/chats.test.ts`
- `packages/server/tests/api/chats.integration.test.ts`
- `packages/server/tests/lib/webhook-delivery.integration.test.ts`
- `packages/server/tests/migrations/agent-ownership.test.ts`
- `docs/chats-api.md`, `docs/operations.md`

**Out of scope**:
- Search and billing outboxes.
- Changing message signature/canonical record formats or direct S2 read policy.
- Exactly-once cross-store guarantees.
- Replacing S2, exposing plaintext reveals, or widening webhook delivery access.
- Client UI redesign.

## Git workflow

- Branch: `codex/yello-chat-send-recovery`
- Prefer two commits: `feat(chat): persist recoverable send intents`, then `fix(chat): replay post-append side effects`.
- Do not push or open a PR unless instructed.

## Steps

### Step 1: Write a failure-boundary integration matrix

Before implementation, add tests for failure: before intent commit, during reveal persistence, before S2 append, after S2
append/before append-state recording, during webhook enqueue, and during completion. Retry the same client message ID after
each injected failure and assert one logical message, durable reveals, and one webhook attempt per endpoint. Add a
same-ID/different-content conflict case.

**Verify**: the current implementation fails the post-append recovery and conflict cases.

### Step 2: Define the durable send-intent state machine

Add a table keyed by `(chatId, authorUserId, clientMessageId)` with content hash, signed record payload or reconstructible
canonical fields, status, append metadata, attempt/error timestamps, and a recoverable claim/lease if a worker is used.
Store only encrypted reveal values through the existing secret-encryption path. Add database checks for closed status names
and required fields per terminal state. Rebuild the single fresh baseline and extend migration invariants.

**Verify**: migration tests accept every legal state, reject impossible combinations, and preserve one baseline.

### Step 3: Persist intent and reveals before append

Within one PostgreSQL transaction, reserve the idempotency key, persist encrypted reveal material, and store the exact
canonical message to append. On key reuse, compare immutable author/chat/content hash: return/resume the existing intent if
identical, otherwise return 409. Never place plaintext reveal values in logs, errors, or the outbox payload.

**Verify**: failures before S2 leave no visible message; retry safely resumes or recreates one intent.

### Step 4: Append and record completion idempotently

Append the stored canonical record to S2, using client message ID as the stable logical ID. Handle ambiguous append outcomes
explicitly: if the S2 API cannot prove idempotency or query by logical ID/position, stop and report rather than assuming a
retry is safe. Record append metadata with a conditional state transition owned by the current claim.

**Verify**: injected network ambiguity does not knowingly append twice; otherwise the relevant STOP condition is reported.

### Step 5: Enqueue webhook work and converge

After append is confirmed, idempotently enqueue one attempt per active endpoint using a database uniqueness key that makes
replay harmless. Mark the send complete only when required post-append DB work is durable. Provide a retry path—request
retry and/or leased worker—that resumes incomplete intents without re-sanitizing or changing signed content.

**Verify**: repeated completion runs create one attempt per endpoint and converge to complete.

### Step 6: Preserve the API contract intentionally

Return the existing message/append/webhook fields on completed sends. Define status codes for newly reserved, resumed,
conflicting, and still-recovering requests in `docs/chats-api.md`. Do not return 201 while known required side effects lack
a durable retry path.

**Verify**: route tests cover each response and existing clients compile without response-shape breakage.

### Step 7: Run final gates

Run focused tests, migration invariants, touched lint, typecheck, and full validation. Confirm one migration baseline and
inspect scope.

**Verify**: every command exits 0 and only in-scope files plus the index changed.

## Test plan

- Failure injection at every PostgreSQL/S2/webhook boundary followed by retry.
- Same idempotency key and content resumes; different content returns 409.
- Reveals are encrypted and durable before referenced tokens are visible.
- Webhook enqueue replay produces one attempt per endpoint.
- Worker/claim crash recovers; stale claim cannot overwrite progress.
- Existing signing, sanitization, authorization, rejection, and response tests remain green.

## Done criteria

- [ ] Every accepted send has a durable recovery record keyed by client message ID.
- [ ] Known reveal/enqueue failures cannot become unrecoverable partial success.
- [ ] Replays are idempotent in PostgreSQL and webhook enqueue.
- [ ] S2 ambiguity is handled with a proven API guarantee or reported STOP.
- [ ] Focused tests, migration tests, typecheck, lint, and full validation pass.
- [ ] Plan 013 is marked DONE.

## STOP conditions

- S2 provides neither idempotent append nor a reliable way to reconcile an ambiguous append by logical message ID.
- Correctness would require storing plaintext reveal values outside the existing encryption boundary.
- Plan 012 has not landed or webhook attempts lack an idempotent uniqueness/claim contract.
- Implementation requires changing the signed message record format or replacing S2.
- A verification fails twice.

## Maintenance notes

Reviewers should walk the failure matrix, not only the happy path. Any future post-append side effect must join the same
recoverable state machine or be explicitly classified as optional telemetry.
