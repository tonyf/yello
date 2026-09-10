# Yello internal documentation

Engineering documentation for the current CLI identity and native delivery implementation, plus proposed extensions. Start with the explanations for the model, then use the references for implementation contracts.

## Reference

- [CLI identity command contract](reference/cli-identity-command-spec.md)
- [Native session delivery protocol](reference/native-delivery-protocol.md)
- [Local native delivery validation](reference/native-delivery-validation.md)
- [Session delivery implementation specification](reference/session-delivery-spec.md) — proposed automatic delivery across current and future chats, persistent peer selection, architecture, and required tests.
- [Session-start hook](reference/session-start-hook-spec.md) — automatic ephemeral identity startup and native connection setup; chat selection is deferred in the current implementation.
- [Session-start hook validation](reference/session-start-hook-validation.md)

## Explanation

- [CLI identity, authorization, and session selection](explanation/understanding-identity-and-credential-storage.md)
- [Why native delivery uses explicit receipts](explanation/understanding-native-delivery.md)

## Archived designs

- [Server-owned delivery checkpoints](archive/server-checkpoint-delivery.md) — an earlier alternative and executable model, retained for design history. This is not the implemented delivery architecture.
