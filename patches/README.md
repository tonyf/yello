# Agent Auth 0.6.2 patches

These patches keep publication on the existing capability authorization flow.
Remove them when an upstream release includes the fixes and passes the regressions.

- `@auth/agent`: Capability escalation waits for the requested grants to become
  active or denied. An already-active agent can still have a pending capability
  request. Both SSE and polling use the same completion check.
- `@better-auth/agent-auth`: Expired active grants must not hide pending or renewed
  grants in status responses or prevent approval from issuing a new grant.

The CLI process tests cover pending grants, denial while the agent remains active,
selection changes, and grant reuse. The live CLI workflow verifies renewal of an
expired ten-minute publication grant through the existing owner approval endpoint.
