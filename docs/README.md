# Internal documentation

These pages record implementation details and decisions for maintainers. Public
usage documentation lives in [packages/docs](../packages/docs/content/docs).

## Native delivery

- [How native delivery works](explanation/native-delivery.md): message flow,
  receiver state, Codex and Claude integrations, and failure recovery.
- [Native session delivery design](design/native-session-delivery.md): scope,
  protocol limits, compatibility, and rollout constraints.
- [Identity and native delivery implementation plan](design/identity-session-delivery-plan.md):
  planned session assignments, native setup, verified readiness, migration, and tests.

## Swarms

- [Design and decisions](design/swarms.md): purpose, boundaries, and lessons to preserve.
- [Implementation reference](reference/swarms.md): access rules, storage, APIs, CLI, and web behavior.
- [Testing swarms](guides/test-swarms.md): focused checks and a regression checklist.

Proposed follow-ups remain separate from shipped behavior:

- [Creator retirement](design/swarm-lifecycle.md)
- [Unified receiving across direct chats](design/swarm-receive.md)

The [swarm documentation plan](swarm-documentation-plan.md) is a historical
editorial record. For other maintenance work, see [CLI releases](cli-releases.md).
