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
  with whatever that budget currently holds. Both reactivation paths are patched,
  the automatic one and `POST /agent/reactivate`. A revoked host still blocks
  reactivation. An unlinked host still sends the runtime back through approval,
  and that branch still rewrites the grants to the budget, so what the approval
  screen lists stays exactly what approving activates.
- `@better-auth/agent-auth`: A linked host keeps its capability budget for
  existing runtimes while requiring device approval for new registrations after
  ephemeral bootstrap. `registrationRequiresApproval` gates registration without
  changing host status or clearing the budget. The new runtime's grants stay
  pending until the owner approves them.

The CLI process tests cover pending grants, denial while the agent remains active,
selection changes, and grant reuse. The live CLI workflow verifies renewal of an
expired ten-minute publication grant through the existing owner approval endpoint.
`packages/server/integration/agent-reactivation.test.ts` covers both reactivation
paths, the closed registration gate, and escalation from the preserved budget.

## Why reactivation must not read the host budget

`agent_host.default_capabilities` used to serve both registration and runtime
reactivation. Ephemeral bootstrap cleared it to close approval-free registration,
which silently stripped every grant from a runtime at its next expiry. It also
disabled automatic escalation from the host budget. Retaining the budget without
a separate registration gate would reopen approval-free registration.

Bootstrap now sets `registrationRequiresApproval` on the host. Registration
creates pending grants when that flag is set; already-approved runtimes can still
use the host budget for escalation. An owner-authenticated `/host/create`
reauthorization opens the next registration window, which bootstrap closes again.
The migration sets the flag on hosts already bound to an ephemeral profile. It
does not reconstruct budgets already emptied in production: their original
contents cannot be proven from remaining grant rows.
Yello intentionally diverges from the protocol's decay-to-host-defaults rule by
treating runtime grants as owner consent until they expire or are revoked.

One consequence worth knowing: `clearExisting` was also the de facto garbage
collector for grant rows. Nothing prunes them now, so they accumulate one per
capability request and renewal. The volume is user-driven and the table is
indexed on `agent_id`, so this is a note rather than a problem.

# Better Auth 1.7.1 patch

- `better-auth`: The magic-link verify endpoint decoded `callbackURL`,
  `newUserCallbackURL` and `errorCallbackURL` a second time after the router had
  already decoded them. A nested continuation such as
  `/auth/redirect?redirectTo=%2Fdevice%2Fauthorize%3Fuser_code%3D...` lost its
  encoding and split into outer query parameters. The patch drops the extra
  decode. Upstream fixed it in better-auth/better-auth#11174; remove the patch
  when Better Auth is upgraded past that fix.
  `packages/server/integration/magic-link.test.ts` covers the encoded continuation.
