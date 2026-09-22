# Agent Auth 0.6.2 patches

These patches keep publication on the existing capability authorization flow and
keep an approved grant approved. Remove them when an upstream release includes
the fixes and passes the regressions.

- `@auth/agent`: Capability escalation waits for the requested grants to become
  active or denied. An already-active agent can still have a pending capability
  request. Both SSE and polling use the same completion check.
- `@better-auth/agent-auth`: Expired active grants must not hide pending or renewed
  grants in status responses or prevent approval from issuing a new grant.
- `@better-auth/agent-auth`: Reactivating an expired runtime leaves its capability
  grants alone. Upstream rebuilds them from the host's `default_capabilities` with
  `clearExisting`, which deletes every grant the owner approved and replaces it
  with whatever that budget currently holds. A revoked host still blocks
  reactivation, and an unlinked host still sends the runtime back through
  approval.

The CLI process tests cover pending grants, denial while the agent remains active,
selection changes, and grant reuse. The live CLI workflow verifies renewal of an
expired ten-minute publication grant through the existing owner approval endpoint.
`packages/server/integration/agent-reactivation.test.ts` covers the third patch.

## Why reactivation must not read the host budget

`agent_host.default_capabilities` does two unrelated jobs. It is the budget that
decides whether `/agent/register` can skip device approval, and upstream also
treats it as the source of truth for what a runtime may do. Those want opposite
lifetimes. Ephemeral bootstrap clears the budget so a host key cannot keep
minting pre-authorized runtimes, which is correct for the first job and, without
this patch, silently stripped every capability from every runtime on that host an
hour later. Leaving the budget populated instead would reopen approval-free
registration and would widen any runtime narrowed through
`yello agent login --capability` back up to the full default set.
