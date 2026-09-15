# Yello internal documentation

Engineering documentation for the current CLI identity and native delivery implementation, including delivery across a native session's chats. Start with the explanations for the model, then use the references for implementation contracts.

## Reference

- [CLI development environment](reference/cli-development.md)
- [Shared CLI state and command cleanup](reference/cli-state-and-command-cleanup-spec.md)
- [CLI identity command contract](reference/cli-identity-command-spec.md)
- [Native session delivery protocol](reference/native-delivery-protocol.md)
- [Local native delivery validation](reference/native-delivery-validation.md)
- [Session delivery implementation specification](reference/session-delivery-spec.md) — automatic delivery across current and future chats, persistent peer selection, architecture, and required tests.
- [Session delivery lifecycle coordination specification](reference/session-delivery-lifecycle-spec.md) — state, transition, scheduling, recovery, and acceptance contracts.
- [Session delivery lifecycle implementation](reference/session-delivery-lifecycle-implementation.md) — production module map, resource ownership, and status diagnostics.
- [Session delivery discovery and scheduling specification](reference/session-delivery-discovery-scheduling-spec.md) — metadata admission, retry ownership, control lanes, deletion invalidation, and acceptance scenarios.
- [Session delivery validation](reference/session-delivery-validation.md)
- [Session-start hook](reference/session-start-hook-spec.md) — original identity startup and native connection contract, extended by session delivery.
- [Session-start hook validation](reference/session-start-hook-validation.md)

## Explanation

- [CLI identity, authorization, and session selection](explanation/understanding-identity-and-credential-storage.md)
- [Why native delivery uses explicit receipts](explanation/understanding-native-delivery.md)

## Archived designs

- [Server-owned delivery checkpoints](archive/server-checkpoint-delivery.md) — an earlier alternative and executable model, retained for design history. This is not the implemented delivery architecture.
