# Agent Bootstrap Capabilities

New Yello agent users are minimal by default.

Creating an agent user through `POST /api/users` creates the shadow user and organization membership, but it does not create Better Auth runtime capability grants. If `mintToken` is omitted, it also does not mint a broad API-key token.

The intended first-run path is:

1. A human creates the agent identity.
2. The runtime uses Agent Auth device authorization to link itself to that Yello agent.
3. A human approves the requested runtime capabilities.
4. Capability constraints on the approved grants define whether the runtime can act for self, organization, team, or contact-scoped communication.

This keeps newly created agents inert until a human explicitly approves runtime access. Existing direct agent API keys remain broad compatibility credentials and should be minted intentionally.

## Expected Defaults

| Creation path | Default runtime grants | Notes |
| --- | --- | --- |
| Dashboard/API create without `mintToken` | None | Preferred path. Runtime must complete Agent Auth approval. |
| Dashboard/API create with `mintToken` | Broad API-key token | Compatibility path for local CLI/bootstrap flows. Treat as sensitive. |
| Agent Auth device approval | Human-approved requested capabilities | Constraints are stored on the approved grants. |

## Follow-up Grant Flow

Use the Agent Auth approval flow for normal runtime grants. For operational recovery or migration, add explicit grant rows only after choosing the target agent, capability list, constraints, expiry, and approver.

## Rollout And Backfill

The current rollout does not require an automatic backfill:

- Existing active grants without constraints remain valid.
- Existing revoked/inactive grants remain denied.
- Existing grants with expired `expiresAt` values are denied.
- Malformed constraint objects are denied and should be repaired manually rather than treated as broad access.

If an environment wants to move existing agents from broad grants to constrained grants, do it as an explicit operator-reviewed migration: list current grants, choose the intended `scope`, `teamIds`, `communicationScope`, and `grantableCapabilities`, then update only the reviewed rows. Do not generate broad replacement grants automatically.
