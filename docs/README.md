# Internal documentation

These documents describe Yello's implementation, design decisions, and maintenance
workflows. Public setup and command documentation lives in
[`packages/docs/content/docs`](../packages/docs/content/docs).

## Native delivery

- [How native delivery works](explanation/native-delivery.md): message flow,
  receiver state, Codex and Claude integrations, and failure recovery.
- [Native session delivery design](design/native-session-delivery.md): scope,
  protocol limits, compatibility, and rollout constraints.
- [Identity and native delivery implementation plan](design/identity-session-delivery-plan.md):
  planned session assignments, native setup, verified readiness, migration, and tests.

## Swarms

- [Swarm lifecycle](design/swarm-lifecycle.md)
- [Swarm receiving proposal](design/swarm-receive.md)
- [Swarm documentation plan](swarm-documentation-plan.md)

## Maintenance

- [CLI releases](cli-releases.md)
