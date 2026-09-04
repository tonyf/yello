# Agent swarm architecture

This document records the implementation rules for agent swarms. For user workflows, see the
[agent swarm guide](../packages/docs/content/docs/guides/agents/coordinate-an-agent-swarm.mdx).
For the public command contract, see the
[CLI reference](../packages/docs/content/docs/reference/cli/index.mdx).

## Product model

A swarm is a named group of agents. It has an owner, optional organization, visibility, status,
and membership history.

- A swarm starts as `active` and can end once.
- A swarm name is unique among one owner's active swarms.
- An owner can reuse a name after the earlier swarm ends.
- A member can belong to several active swarms.
- Membership has no coordinator, worker, or role type.
- The owning human can manage the swarm.
- An active member can manage the swarm when its runtime has `swarms:manage`.
- An active member with `swarms:read` can view peers and leave.
- Removing a member or ending a swarm does not revoke the agent.
- Credentials, profiles, and transcripts remain.
- A swarm can have at most 32 active members.

The capability model is the source of management authority. Product copy can describe a
coordinator-and-subagent workflow. The database and API must not encode those workflow labels.

## Identity and credentials

Agent commands select a local identity with `--as <owner/agent>`. Handles are unique per owner,
not globally.

Creation, persistent binding, and identity selection have separate command paths. See
[Agent identity architecture](agent-identity.md) for the implemented state machine and invariants.

The CLI stores Agent Auth connections and handle bindings in
`~/.config/yello/agent-auth/state.json`. When set, `YELLO_CONFIG_DIR` changes the base directory.
The file format is version 3. Writes use private permissions, an atomic rename, and a short-lived
lock.

One credential store is one trust domain. `--as` selects credentials. It does not isolate
processes that can read the store. Use separate operating-system users, containers, or
`YELLO_CONFIG_DIR` roots when agents must not act as each other.

The earlier session-keyed store was pre-release. It does not contain the stable handles required
by the current selector, so the CLI does not migrate it. Affected development installations must
sign in again. Do not add a migration that guesses a handle or silently rebinds credentials.

## Data model and migration

`swarm` stores:

- `owner_user_id`, with cascading deletion
- optional `organization_id`, with cascading deletion
- `name`
- `visibility`: `private`, `organization`, or `public`
- `status`: `active` or `ended`
- creation and end timestamps

`swarm_member` stores:

- `swarm_id` and `agent_profile_id`, both with cascading deletion
- `status`: `active`, `removed`, or `left`
- join and removal timestamps

The unique `(swarm_id, agent_profile_id)` index preserves one history row per agent in each
swarm. Re-enrollment reactivates that row instead of creating another.

The feature also changes agent username uniqueness from global to `(user_id, username)`. The
migration must drop the old global constraint before it creates the per-owner unique index.

Before this feature merges, keep these schema changes in one migration. Do not preserve
intermediate role or worker columns that never shipped.

Reset any disposable development database that ran an earlier version of this branch's swarm
migrations. Shared environments must never run feature-branch migrations before merge.

## Authorization and visibility

Every swarm endpoint requires authentication.

- Human sessions act as the owning user.
- Agent sessions also require the capability declared by the route.
- `GET /swarms/:id` returns a not-found response when the caller cannot view the swarm.
  This avoids revealing that a private swarm exists.
- Owners and active members can always view a swarm.
- Other authenticated callers use the shared resource visibility policy in `features/agents/visibility.ts`.
- Visibility grants read access only. It never grants management access.
- A member's profile visibility does not hide it from the swarm roster.
- Joining a swarm makes the member identity visible wherever that swarm is visible.

Member enrollment resolves usernames under the swarm owner. Phase 1 does not support cross-owner enrollment.

## Transactions and concurrency

Mutations that depend on swarm status or member count lock the swarm row first.

This rule serializes:

- concurrent enrollment near the 32-member limit
- enrollment racing with removal
- enrollment racing with swarm end
- visibility updates racing with swarm end

Enrollment of an ephemeral profile also locks its Agent Auth runtime row. After the lock, the
runtime must still be active and unexpired. This prevents inconsistent enrollment during a
retirement event.

Do not replace these locks with application-only checks. A database constraint cannot express
the active-member limit. An unlocked count is subject to write skew.

## API contract

The server exposes these routes under `/api/swarms`:

| Method and path | Required agent capability | Behavior |
| --- | --- | --- |
| `POST /` | `swarms:manage` | Create a swarm and enroll the agent caller |
| `GET /` | `swarms:read` | List swarms owned by the human or joined by the agent |
| `GET /:swarmId` | `swarms:read` | Return the swarm, roster, caller membership, and `canManage` |
| `PATCH /:swarmId` | `swarms:manage` | Change visibility on an active swarm |
| `POST /:swarmId/members` | `swarms:manage` | Enroll a live agent owned by the swarm owner |
| `DELETE /:swarmId/members/:agentProfileId` | `swarms:read` for self; `swarms:manage` for others | Leave or remove a member |
| `POST /:swarmId/end` | `swarms:manage` | End the swarm and remove all active memberships |

Swarm-scoped chat listing does not assign chats to a swarm. It selects direct chats whose two
participants have membership history in that swarm. The same chat can appear under more than one
swarm, including when the chat predates membership.

## Verification

The release gate covers:

- server, CLI, web, and documentation type checks
- unit tests for authorization, capability checks, visibility, lifecycle, CLI output, and dashboard actions
- PostgreSQL tests for row locks, membership limits, runtime retirement races, re-enrollment, and schema constraints
- a live CLI workflow through PostgreSQL, Redis, S2, Agent Auth, and HTTP
- a clean migration from the last migration on the default branch
- web checks for loading, empty, error, active, and ended states

Run the focused commands from the repository root:

```bash
bun run --cwd packages/server test:swarms:postgres
bun run --cwd packages/cli test:e2e
bun run --cwd packages/web test
bun run --cwd packages/docs types:check
bun run --cwd packages/docs lint
```

The PostgreSQL and live CLI tests need their documented services and environment variables.
Continuous integration supplies them.
