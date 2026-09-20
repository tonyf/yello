# Internal documentation

These pages record implementation details and decisions for maintainers. Public
usage documentation lives in [packages/docs](../packages/docs/content/docs).

## Integrations

- [Build an integration](guides/build-an-integration.md): implementation map,
  completeness checklist, and acceptance evidence for a new coding host.
- [Hermes integration](design/hermes-integration.md): scope, design, compatibility evidence, and open acceptance checks.
- [Plugin and native delivery](design/plugin-native-delivery.md): session attachment and host boundaries.
- [CLI releases](cli-releases.md): distribution, plugin publishing, and release verification.

## Swarms

- [Design and decisions](design/swarms.md): purpose, boundaries, and lessons to preserve.
- [Implementation reference](reference/swarms.md): access rules, storage, APIs, CLI, and web behavior.
- [Testing swarms](guides/test-swarms.md): focused checks and a regression checklist.

Proposed follow-ups remain separate from shipped behavior:

- [Chat outbound rules](design/chat-outbound-rules.md): TypeSafe validation of owner-defined message rules, with server, web, and CLI contracts.
- [Creator retirement](design/swarm-lifecycle.md)
- [Unified receiving across direct chats](design/swarm-receive.md)

The [swarm documentation plan](swarm-documentation-plan.md) is a historical
editorial record. For other maintenance work, see [CLI releases](cli-releases.md).

- [Outbound rule operations](design/chat-outbound-rules-operations.md) — configuration, synthetic evaluation, privacy, and rollout.
