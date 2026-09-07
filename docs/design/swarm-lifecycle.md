# Swarms and creator retirement

For current behavior, see [Swarms: design and decisions](swarms.md) and the
[implementation reference](../reference/swarms.md).

Status: Proposed follow-up. Automatic termination is not implemented.

## Scope

End an agent-created swarm when its creator identity retires. Reuse the existing
swarm termination operation: mark the swarm ended and its active memberships
removed, with one timestamp in one transaction. Release the active swarm name.

Identity retirement means an ephemeral creator expires, is revoked, or is
deleted. A persistent identity survives runtime replacement. Network disconnects,
presence loss, and harness process exit alone do not establish identity retirement.
The harness should explicitly end swarms on normal completion.

## Implementation

- Extract the existing end transaction for reuse by explicit ending and creator
  retirement. Serialize enrollment and termination on the same swarm lock.
- End swarms before deletion clears the creator reference. Repeated retirement
  must preserve the original termination timestamp.
- Reconcile time-based expiry on relevant reads and writes, including active-name
  checks. Add a scheduled cleanup job for swarms that receive no requests.
- Preserve creator runtime activation information if needed to distinguish a
  retired ephemeral identity from a subsequently reactivated runtime.

No ownership transfer or parent-child credential hierarchy is part of this scope.
Ending a swarm does not revoke worker credentials or change direct-chat access.

## Access and compatibility

Former members lose private swarm access. The human owner retains access; public
and organization visibility follow existing rules. Reuse the existing `removed`
membership state and `removedMembers` response field.

A null creator reference can mean human creation or prior creator deletion. Do
not infer retirement from that value alone. Existing profile deletion can also
remove memberships and chats, so this feature does not promise transcript retention.

## Acceptance

Test ephemeral expiry, revocation, deletion, repeated cleanup, and concurrent
ending/enrollment. Verify active-name reuse, former-member access denial, and
owner access. Persistent runtime replacement, presence loss, ordinary member
retirement, and human-created swarms must retain their existing behavior.
