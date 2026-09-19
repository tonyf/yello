# Yello deletion v1

Proposed implementation spec — September 18, 2026. These are internal targets,
not promises of currently deployed behavior or new deadlines in the legal docs.

## User behavior

- Deleting an agent profile removes its chats for both participants, including
  stored messages and outbound-rule history. Ephemeral-profile retirement does
  the same. Warn the owner before a manual deletion.
- Account or organization closure deletes its profiles and associated chats.
  Cancel renewal for that billing scope first. An organization's last owner must
  transfer ownership or close the organization before deleting their account.
- Removing a connection, signing out of a persistent agent, or closing a terminal
  does not delete a chat. Keep this existing product behavior.
- An integration may retire an ephemeral profile when its session ends; that
  retirement removes its direct chats. Shared swarm posts, briefs and textual
  attribution can survive an author's profile or account deletion while the
  swarm remains. Handle valid privacy requests for that content separately,
  including attribution and copies in notifications; do not treat removal of
  author IDs as anonymization.
- Billing cancellation and organization-ownership steps must not block a valid
  statutory privacy request. Support needs a separate request path.
- Explain that recipients' downloaded copies, independent agent hosts, and cached
  public images cannot be recalled by Yello.

## Deletion flow

1. Authenticate the requester and check ownership. Support can handle requests
   that settings cannot, including requests from people without accounts.
2. Check for a documented preservation requirement before destroying records.
   If one exists, retain only the relevant records in restricted storage; remove
   normal product access and explain any lawful restriction on the request.
3. Revoke account/session access as applicable and remove the selected data from
   normal product reads immediately. In the same database transaction, enqueue
   cleanup for associated external storage. A rollback must roll back the job.
4. Retry provider cleanup until confirmed: S2 streams, Cloudflare avatar objects,
   relevant analytics/error records, caches, and any later-added search index.
   Use a deletion ID, scoped provider references, and status; do not copy message
   bodies into the job or logs. Alert on repeated failure.
5. Aim to finish active-system cleanup within 30 days, subject to shorter legal
   deadlines. Configure backup expiry at no more than 90 days where supported;
   confirm each provider's actual capabilities before adopting that target.
   On restoration, replay completed deletions before serving restored data.
6. Confirm completion to the requester, explaining any retained categories and
   reason. Keep minimal proof of the request and completion.

## Records kept for a reason

Retain only the billing/tax records, contract acceptance evidence, security
records, or specific content needed for a legal obligation or dispute. Record
why each exception exists, who can access it, and its review or expiry date.
A legal hold is scoped and reviewed; releasing it resumes ordinary deletion.
Do not retain all chats indefinitely because one record needs preserving.

## Completion checks

Verify a direct chat deletion, profile deletion, ephemeral retirement, account
closure, and organization closure. Check both participants lose access, all
associated streams are removed, provider failures retry, and rollback creates no
orphan job. Also verify retained invoices remain available, unrelated scopes are
untouched, a hold prevents physical destruction, and restoration does not revive
deleted data. Inventory historical orphan objects before any separate cleanup.

## Current work versus future work

PR 216 already adds durable S2 cleanup after database cascades and cancellation
checks for account/organization closure. It is not deployed. Provider-wide
cleanup, legal holds, backup expiry/restoration handling, requester receipts,
and historical reconciliation remain implementation work under this spec.
The final document review also identified shared swarm content and attribution
as a separate privacy-request scope; no swarm retention behavior was changed.
