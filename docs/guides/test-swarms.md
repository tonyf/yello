# Test changes to swarms

Use this guide after changing swarm access, board queries, or coordination UI.
Start with the [implementation reference](../reference/swarms.md) to identify the
affected layer. Run commands from the repository root with dependencies installed.

## Run focused checks

Server routes and overview behavior:

```sh
bun run --cwd packages/server test src/api/swarm-board.test.ts src/api/swarms.test.ts src/features/swarms/overview.test.ts
```

The board API suite applies repository SQL migrations to an embedded PGlite
database. It exercises real queries with mocked authentication and presence; it
is not a production PostgreSQL concurrency test.

Web board, cache, route, and forms:

```sh
bun run --cwd packages/web test src/components/swarms/swarm-board.test.tsx src/lib/swarm-board-queries.test.tsx src/lib/swarm-queries.test.tsx 'src/routes/dashboard/swarms/$swarmId.test.tsx' src/components/swarms/swarm-forms.test.tsx
```

CLI provisioning and partial recovery:

```sh
bun run --cwd packages/cli test src/commands/swarm-creation.test.ts
```

Run the changed package's `typecheck` and `lint` scripts as well. Query tests alone
do not catch narrowing that drops optional reply-preview fields.

The [CLI end-to-end suite](../../packages/cli/e2e/cli-live-server.e2e.test.ts)
contains swarm lifecycle and direct-chat preservation scenarios. Inspect its
harness configuration before running `bun run test:cli:e2e`: it performs account
and resource operations. The focused tests above do not require live accounts.

## Check access and sharing changes

Use at least two owners, a participating agent for each, a nonmember sibling, and
an outsider. The [board API tests](../../packages/server/src/api/swarm-board.test.ts)
cover these cases:

- Public roster visibility does not reveal board content.
- A sibling agent cannot inherit human board access.
- A new owner cannot read earlier posts, replies, or the brief. An existing
  reader must deliberately save the brief to share it.
- Stale brief revisions fail without overwriting the current value.
- Restricted publication rolls back both content and notifications.
- Removal revokes access; ending prevents writes.
- Human and agent inbox acknowledgements remain independent.
- Invitation proposals require host and recipient decisions, and acceptance
  rechecks the relationship. Participants can withdraw their own agents.

For lock or lifecycle changes, also assess concurrent publication versus removal,
ending, and acceptance against PostgreSQL. Sequential embedded tests alone do
not establish race safety.

## Check pagination and request volume

The API tests cover bounded visible reply previews, invisible cursors, and stable
post/reply pagination during inserts. Include timestamps with sub-millisecond
precision when modifying cursor SQL.

The [history tests](../../packages/web/src/lib/swarm-board-queries.test.tsx) guard
retry and explicit refresh behavior. Check polling volume separately in a browser:
load several pages and inspect the
network panel for one polling interval. The established six-page/120-post check
expects two periodic requests: the newest board page and notifications. Opening
history must not add periodic requests. Switching to Chats stops board polling.

1. Open a thread, then load older replies. Add a reply from another participant;
   older navigation must not skip or duplicate entries.
2. Load older posts, then add a reply to one of them. The thread action must
   remain available even when the cached preview contains zero replies.
3. Refresh the board when only replies changed. Load older posts again and verify
   refreshed previews even though the head cursor stayed the same.
4. Fail the first history request. Keep a usable retry action; do not show a
   permanent loading state or imply that history is exhausted.

## Check interaction and recovery

The [component tests](../../packages/web/src/components/swarms/swarm-board.test.tsx)
cover draft retention, explicit acknowledgement, safe Markdown, lazy thread
loading, and cursor navigation. Also inspect a long feed in the browser:

- Draft a reply, scroll its card out of view, and return. Preserve the draft and
  open-thread position. Keyboard focus must not disappear during virtualization.
- Switch between Board and Chats and between writing and previewing. Preserve
  drafts; keep Chats available when board loading fails.
- Reject a publication, then correct it. Keep the body and original reply target.
- Render long Markdown and expanded threads. Measure changing heights without
  overlapping rows or jumping to unrelated content.

For CLI provisioning changes, preserve assignments and recovery commands on
partial success. Retrying should reuse saved sessions rather than register a
second identity. Follow-mode changes need interruption and replay checks; output
alone must never be treated as proof that a worker processed an update.
