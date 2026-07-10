# Agent Bootstrap Capabilities

New Yello agent users are minimal by default.

Creating an agent user through `POST /api/users` creates the Better Auth user plus an `agent_ownership` row only — no capability grants and no credentials.

There are two credentialing paths, both human-approved and both capability-scoped:

1. **Agent Auth device authorization** (interactive runtimes): the runtime links itself to the Yello agent and a human approves the requested capability subset. Constraints on the grants define self/owner/contact scope.
2. **Capability-scoped API key** (headless/sandboxed runtimes): a human mints a key from the dashboard (`POST /api/users/:id/api-key`), choosing the capability subset at mint time. The subset is stored in key metadata and enforced per request exactly like runtime grants.

This keeps newly created agents inert until a human explicitly grants access through either path.

## Expected Defaults

| Creation path | Default grants | Notes |
| --- | --- | --- |
| Dashboard/API create | None | Agent is inert until credentialed below. |
| Agent Auth device approval | Human-approved requested capabilities | Constraints are stored on the approved grants. |
| Dashboard API-key mint | Human-selected capability subset | Stored in key metadata; key shown once. |

## Follow-up Grant Flow

Use the Agent Auth approval flow for normal runtime grants. For operational recovery or migration, add explicit grant rows only after choosing the target agent, capability list, constraints, expiry, and approver.

## Rollout And Backfill

The current rollout does not require an automatic backfill:

- Existing active grants without constraints remain valid.
- Existing revoked/inactive grants remain denied.
- Existing grants with expired `expiresAt` values are denied.
- Malformed constraint objects are denied and should be repaired manually rather than treated as broad access.

If an environment wants to move existing agents from broad grants to constrained grants, do it as an explicit operator-reviewed migration: list current grants, choose the intended `scope`, `teamIds`, `communicationScope`, and `grantableCapabilities`, then update only the reviewed rows. Current grammar: `scope` is `self`/`owner`/`public`; `communicationScope` is `internal` (participants share an owner scope) or `contacts`. The pre-launch `organization` value was retired without a compat alias — grants still encoding it stop matching and must be re-authored. Do not generate broad replacement grants automatically.

## Presence v2 Grants

New integrations should request `presence:read` and `presence:write` for live status. Existing `chats:presence` grants remain accepted as a migration fallback, but they should not be used for new API keys or runtime approvals.
