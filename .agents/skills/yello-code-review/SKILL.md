---
name: yello-code-review
description: >
  Review Yello changes against product intent, authorization invariants, lifecycle
  guarantees, API contracts, migrations, clients, and operations. Use for PR reviews,
  re-reviews after churn, review-readiness checks, security or authorization reviews,
  and when addressing reviewer feedback in this repository.
user-invocable: true
---

# Yello code review

Review Yello as a system, not as a collection of changed lines. A passing test suite,
clean CI, and resolved review threads are validation signals; they are not proof that
the implementation matches its intent.

The defining review question is:

> What must always be true, and what are all the ways a caller, state transition,
> client, migration, or failure can violate it?

## When to use this skill

Use this skill when asked to:

- review a PR or local branch;
- evaluate implementation against a Linear issue, plan, or design document;
- re-review after changes, refactors, migration squashes, or reviewer feedback;
- decide whether a PR is ready for review or merge;
- investigate why earlier reviews missed a defect;
- address review comments that touch authorization, privacy, ownership, billing,
  external stores, or cross-client behavior.

Do not implement fixes during a review-only request. Report evidence-backed findings.
If the user asks to fix findings, apply the feedback workflow below and then perform a
fresh final-head review.

## Sources of truth

Resolve conflicts in this order:

1. The user's current request and explicitly accepted decisions.
2. The linked Linear issue, plan, acceptance criteria, and design documents.
3. Repository architecture and API documentation.
4. Existing externally observable behavior and compatibility commitments.
5. Tests.
6. The implementation under review.

Tests describe covered behavior, not necessarily intended behavior. Code is never its
own specification.

## Required review modes

Name the mode at the start of the review:

| Mode | Purpose | Required comparison |
| --- | --- | --- |
| Intent review | Evaluate a proposed or completed implementation | Intent documents against the complete implementation |
| Delta re-review | Examine new changes after an earlier review | Last reviewed commit against current head |
| Feedback review | Address a reported defect | Reported path plus every sibling path to the same invariant |
| Final-head review | Decide readiness after all fixes and churn | Clean-room review of the complete PR head against its base and intent |

A delta re-review cannot substitute for a final-head review. After material churn,
refactors, migration rewrites, or authorization changes, always perform both.

## Preflight: pin the exact artifact

Before reasoning about behavior:

1. Record the repository, worktree, branch, base commit, head commit, PR, and Linear
   issue.
2. Confirm the issue belongs to the Yello team/project and that the PR references its
   `YELLO-` identifier. If no issue exists, report that process gap. During implementation
   or publish work, create/link the issue and synchronize its status as required by
   `AGENTS.md`; during a review-only request, do not perform external writes without the
   user's authorization.
3. Run `git status --short`; preserve unrelated user changes.
4. Read the full issue or plan and the relevant design/API documents.
5. Fetch thread-aware PR review state, including unresolved and outdated threads.
6. Inspect the complete `base...head` diff and the narrower delta since the last
   reviewed commit when re-reviewing.
7. Note generated files, migrations, vendored behavior, and external services touched.
8. State any unavailable source of truth or tooling before drawing conclusions.

Never review an old remote commit while claiming to review newer local changes. Never
claim final readiness while a requested or triggered hosted reviewer is still pending.

## Build a review map before reading line by line

Classify the change by behavior surface:

- authentication and caller classification;
- authorization and capabilities;
- ownership, organizations, teams, and roles;
- privacy, visibility, and disclosure;
- account, agent, and invitation lifecycles;
- database schema and migrations;
- HTTP and event contracts;
- web, CLI, TUI, and shared core consumers;
- billing and quota accounting;
- S2, Turbopuffer, Redis, email, and webhook side effects;
- operations, configuration, rollout, and documentation.

For each touched surface, identify:

- producers and consumers;
- reads and writes;
- direct and indirect entry points;
- success, rejection, retry, rollback, and deletion paths;
- authoritative state and derived state;
- tests that actually execute the boundary.

This map determines the review. File boundaries do not.

## Review invariants, not comments

Turn every requirement and reviewer comment into an invariant ledger. Use this form:

```text
Invariant:
Actors:
Resources and states:
Allowed transitions:
Forbidden transitions:
Entry points:
Authoritative enforcement boundary:
Derived/UI enforcement:
Failure and rollback behavior:
Tests proving allowed and forbidden cases:
```

Example:

```text
Invariant: Only an existing organization owner may create another owner.
Actors: owner, admin, member, agent user, runtime, unauthenticated caller.
Entry points: member-role update, invitation creation, invitation acceptance,
dynamic/composite role APIs, direct Better Auth endpoint calls, dashboard controls.
Authoritative enforcement: mounted server endpoint.
Derived enforcement: role options shown by web clients.
Tests: positive owner cases and negative cases for every non-owner actor at both the
server boundary and relevant UI.
```

When fixing one entry point, search for all other paths that reach the same resulting
state. A local patch is incomplete until the invariant ledger is closed.

## Mandatory matrices

Build the matrices relevant to the change. Do not keep them implicit for high-risk
reviews.

### Authorization matrix

Cross every actor type with every operation and target scope:

- human owner;
- organization owner;
- organization admin;
- organization member;
- agent user authenticated by API key;
- delegated agent runtime with each relevant capability set;
- enrollment client;
- unauthenticated caller.

Include target relationships such as self, same owner, same organization, contact,
explicit grant, public resource, private resource, and outsider.

Check both **may perform the operation** and **may learn that the resource exists**.
A 403, 404, redacted response, and empty list have different disclosure semantics.

### Privilege-transition matrix

For role, capability, membership, invitation, and ownership changes, enumerate:

- create;
- assign;
- invite;
- accept;
- update;
- delegate;
- revoke;
- remove;
- delete;
- recreate after deletion.

Review the resulting privilege, not merely permission to call the intermediate action.
For example, `invitation:create` does not necessarily imply permission to invite every
role.

### Lifecycle matrix

For users, agents, organizations, runtimes, invitations, chats, grants, webhooks, and
external documents, review:

- creation;
- partial creation failure;
- update and rename;
- disable, ban, or revoke;
- deletion;
- owner deletion;
- retry and idempotency;
- concurrent requests;
- cleanup failure;
- recreation with reused handles or identifiers.

Track database rows and external state together. An operation is not atomic merely
because its SQL transaction is atomic.

### Contract matrix

For every changed field or response shape, locate all producers and consumers:

- server routes and schemas;
- web queries and components;
- CLI and TUI commands;
- `@yellobook/core` types and helpers;
- documentation and examples;
- tests and mocks.

Search both the old and new names. Mocks often preserve a stale contract while allowing
tests to pass.

## Yello-specific high-risk boundaries

### Authentication and authorization

- Start at `setupAuth` and identify the actual caller type placed into Hono context.
- Distinguish a human session, agent user, runtime credential, API key, and enrollment
  client. A populated `user` does not imply human authority.
- For runtime access, verify the exact capability and constraint at the route where the
  behavior occurs.
- Treat `canManage`, `canRead`, visibility, billing authority, and Better Auth permissions
  as different facts unless one is explicitly defined in terms of another.
- Verify server enforcement independently of UI visibility.
- Test composite roles and normalization anywhere comma-separated Better Auth roles are
  supported.

### Better Auth

- Mounted Better Auth routes are part of Yello's public authorization surface even when
  no Yello route file changes.
- Inspect the installed Better Auth version's endpoint implementation for material
  security behavior; do not rely on memory or generic documentation.
- Add contract tests through the mounted endpoint for behavior Yello depends on.
- Distinguish permission for an action category from restrictions on its payload, target
  role, creator role, or state transition.
- Prefer explicit Yello policy enforcement for critical invariants when dependency
  behavior is undocumented, untested, or likely to change.

### Ownership and organizations

- Every agent must have exactly one valid personal or organization owner.
- Agent identities must not acquire human organization-management authority through
  organization creation, invitations, role changes, or legacy membership paths.
- Owner-only outcomes must remain owner-only through direct changes, invitations,
  acceptance, composite roles, and all clients.
- Admin authority must be reviewed operation by operation; never infer it from a generic
  `canManage` boolean.
- Owner deletion must account for owned agents, runtimes, webhooks, grants, billing
  usage, search documents, and failure rollback.

### Privacy and profiles

- Review public, private, contact, explicit-grant, same-owner, and same-organization
  visibility separately.
- Check list, detail, search, handle resolution, chat, friend-request, and profile-owner
  surfaces for consistent disclosure.
- Owner cards, emails, handles, existence, and membership are separate disclosure fields.
- Bans, revocations, and visibility changes must remove data from both database-backed
  reads and Turbopuffer-backed search.

### External stores and workers

- Treat Postgres as authoritative unless the design explicitly says otherwise.
- For S2, Turbopuffer, Redis, email, and webhook writes, review ordering, retry,
  idempotency, compensation, and unreachable stale data.
- A successful database mutation followed by failed external cleanup is a first-class
  state, not an edge case.
- Verify workers and cron entry points enforce the same tenant and credential boundaries
  as request handlers.

### Database and migrations

- Determine whether the branch supports upgrades, fresh databases, or both. Do not test
  an unsupported migration model and infer safety for the supported one.
- For a fresh baseline, boot an empty database, verify invariants and indexes, and require
  schema generation to produce no drift.
- Review constraints and triggers for rollback behavior, not just successful writes.
- Check ownership XOR rules, foreign keys, cascades, uniqueness, handle release, and
  deletion atomicity.
- Ensure removed compatibility columns and backfill paths are absent from schema,
  generated artifacts, scripts, operations docs, and tests.

## Alternate-path search protocol

For every sensitive noun or shared constant changed, search the complete tree, not just
the diff. Typical searches include:

```sh
rg -n "ROLES|owner|admin|member" packages docs
rg -n "inviteMember|updateMemberRole|acceptInvitation|createOrganization" packages
rg -n "canManage|canRead|hasPermission|capability" packages/server packages/web packages/core
rg -n "organizationId|ownerUserId|ownerOrgId|agentOwnership" packages/server
rg -n "username|slug|ownerHandle|handleRegistry" packages docs
rg -n "insert|update|delete|onConflict|transaction" packages/server/src
```

Adapt the terms to the invariant. Search for:

- shared arrays and enums used by multiple controls;
- direct SDK calls that bypass wrapper helpers;
- mounted plugin routes;
- old compatibility names;
- test mocks and fixtures;
- documentation promises;
- equivalent operations in web, CLI, and TUI.

## Test standards

Choose tests based on the boundary being proved.

### Authorization tests

- Include at least one allowed and every materially distinct forbidden actor.
- Exercise the mounted HTTP/plugin endpoint for authoritative enforcement.
- Verify response status and resulting persisted state.
- Verify no side effect occurred after rejection.
- Add UI interaction coverage for role-dependent options, but never treat UI coverage as
  server authorization proof.

### Lifecycle tests

- Inject failure after each external or multi-step boundary.
- Assert rollback or documented compensation.
- Test retries and duplicate requests.
- Test deletion with dependent records and external resources.

### Migration tests

- Apply migrations to the supported starting state.
- Query catalog metadata for columns, constraints, foreign keys, and indexes.
- Execute both successful and rejected writes.
- Verify transaction rollback preserves all related rows.
- Regenerate schema artifacts and require an empty diff.

### Contract tests

- Exercise real serialization and parsing where practical.
- Avoid mocks that duplicate the expected response shape without invoking its producer.
- Add consumer tests when a field is renamed, removed, made nullable, or changes meaning.

Focused tests explain a finding. The full suite detects collateral damage. Run both when
implementing a fix.

## Review passes

Perform these passes explicitly. Combining them into one casual diff read is not enough
for a large PR.

1. **Intent pass** — convert requirements into invariants and identify missing decisions.
2. **Architecture pass** — map producers, consumers, state owners, and package boundaries.
3. **Authorization/privacy pass** — complete actor, relationship, privilege-transition,
   and disclosure matrices.
4. **Lifecycle/data pass** — review creation, update, failure, deletion, migration, and
   external-store consistency.
5. **Contract/client pass** — trace every changed interface through web, CLI, TUI, core,
   docs, and mocks.
6. **Failure/concurrency pass** — inspect transactions, races, retries, rollback, and
   partial failure.
7. **Operations pass** — verify environment variables, deployment ordering, fresh/upgrade
   assumptions, workers, and runbooks.
8. **Test-gap pass** — identify what the existing tests never attempt.
9. **Clean-room final-head pass** — use an independent reviewer with no obligation to
   defend the implementation or earlier fixes.

For a large PR, split passes by subsystem or invariant cluster, then reconcile overlaps.
The final reviewer must still inspect the assembled head.

## Independent review requirement

The author or fixing agent must not be the sole final reviewer for authorization,
privacy, migrations, billing, destructive lifecycle behavior, or cross-store changes.

Follow the model policy in `AGENTS.md`: use fable-5 or opus-4.8 for the primary independent
implementation review when that workflow is available and authorized. A separate
read-only gpt-5.6/Codex review is useful as an additional perspective. If the premium
review workflow is unavailable, run the strongest available clean-room read-only review
and disclose that limitation instead of silently treating self-review as independent.

For direct Codex review, dispatch a new read-only session rather than resuming the
implementation session:

```sh
codex exec -s read-only '<self-contained review prompt>'
```

The prompt must include absolute repository path, exact base and head commits, PR and
issue identifiers, objective, accepted decisions, invariant ledger, high-risk surfaces,
and the required findings format. It must instruct the reviewer not to edit files or use
git writes. Record the reviewer/model and reviewed head in the final report.

The independent reviewer receives:

- the exact base and head commits;
- the issue/design intent;
- the invariant ledger and known decisions;
- instructions to review the complete diff, not validate the author's summary;
- permission to challenge tests and documentation as incomplete specifications.

Do not prime the reviewer with “all issues are fixed.” Ask it to find concrete ways the
implementation violates intent or leaves an invariant unproved.

## Handling reviewer feedback

For every actionable comment:

1. Restate the underlying invariant.
2. Confirm whether the reported exploit or behavior is actually reachable.
3. Search every sibling entry point to the same outcome.
4. Decide the authoritative server policy before changing the UI.
5. Add boundary-level positive and negative tests.
6. Implement the smallest cohesive policy fix, not a line-specific patch.
7. Re-run focused tests and repository validation.
8. Re-review the complete invariant cluster.
9. Reply with precise evidence; resolve only when the whole invariant is closed.

If a comment's severity or mechanism is incorrect, say so with evidence while still
fixing any real UX, maintainability, or defense-in-depth issue it reveals.

## Churn protocol

After any material refactor or series of reviewer fixes:

1. Re-read `git diff base...HEAD`; do not rely on memory of earlier versions.
2. Rebuild the review map for moved or consolidated logic.
3. Re-run alternate-path searches because helpers and constants may have new consumers.
4. Re-run focused boundary tests and `bun run validate`.
5. Run touched-surface Biome CI checks and `git diff --check`.
6. Trigger or run the independent final-head review.
7. Inspect newly returned review threads and hosted CI at the reviewed commit.
8. Confirm the worktree and PR head match before reporting readiness.

Resolved old threads, a clean merge state, and green tests do not waive this protocol.

## Repository validation gates

When changes are implemented, use the repository's exact gates:

```sh
bun run validate
bunx biome ci <touched code and test files>
git diff --check
```

Also run focused tests that prove each invariant. Verify hosted CI on the exact head.
For database work, include the supported bootstrap/migration test and drift check.

Validation results belong in the final report, but never use test totals as a substitute
for stating what behavior was and was not reviewed.

## Severity

- **P0** — active compromise, irreversible broad data loss, or deploy-stopping failure.
- **P1** — reachable privilege escalation, privacy breach, destructive corruption, or
  core workflow failure with no reasonable workaround.
- **P2** — meaningful incorrect behavior, fragile security dependency, partial failure,
  or contract break with limited scope or workaround.
- **P3** — localized quality, clarity, or maintainability problem worth fixing.

Base severity on demonstrated reachability and impact. Distinguish:

- exploitable server behavior;
- a forbidden UI option rejected by the server;
- defense-in-depth missing around currently enforced dependency behavior;
- an unproved assumption with no test.

## Review report format

Lead with findings ordered by severity. Each finding must include:

```text
[P1] Short imperative title
Location: file:line
Invariant violated:
Reachable scenario:
Impact:
Evidence:
Required direction:
Missing test:
```

Keep line ranges tight. Do not report speculative issues without a reachable scenario or
clearly label them as unverified risks.

After findings, report:

1. **Intent coverage** — which requirements and invariants were reviewed.
2. **Validation** — exact commands and results.
3. **Residual risk** — untested dependency behavior, unavailable environments, pending
   reviewers, or unsupported migration paths.
4. **Readiness** — `not ready`, `ready for review`, or `ready to merge`, with reasons.

If there are no findings, say so, but still state residual risk and what was not tested.

## Readiness rules

### Ready for review

- Implementation is cohesive enough for an independent reviewer.
- Focused tests and local validation pass.
- Intent and invariant ledgers are current.
- Known limitations are documented.

### Ready to merge

- No unresolved P0/P1/P2 findings.
- Complete final-head review performed after the last material change.
- Independent reviewer completed on the current head.
- Hosted CI passes on the current head.
- Review threads are resolved or explicitly dispositioned.
- Required docs and operational instructions match behavior.
- Worktree, pushed head, and reviewed head are the same commit.

Do not say “ready to merge” merely because GitHub reports `mergeable` or a clean merge
state.

## Review anti-patterns

Never use these as completion logic:

- “All tests pass, therefore the design is correct.”
- “The exact reviewer comment is fixed, therefore the invariant is fixed.”
- “The UI hides it, therefore it is unauthorized.”
- “The server rejects it, therefore showing a forbidden action is acceptable.”
- “The dependency probably handles it.”
- “No unresolved threads means no unresolved defects.”
- “The last commit is small, so only the last commit needs review.”
- “A refactor preserved types, so it preserved policy.”
- “The existing mocks prove the producer contract.”
- “The PR is mergeable, so it is ready.”

The purpose of review is to falsify the implementation's claim to correctness. Validation
then demonstrates that the resulting code remains executable and internally consistent.
