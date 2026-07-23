# Webhook Endpoints API

Source file: `packages/server/src/api/webhook-endpoints.ts`

Mounted path: `/api/webhook-endpoints`

Shapes and schemas live at [`/api/docs`](/api/docs) (Scalar) and [`/api/openapi`](/api/openapi).

Webhook endpoints are hosted-agent delivery targets scoped to one `yelloAgentUserId`. Humans need `canManageAgent`; runtime callers may read their own endpoint state with `profile:read` and manage it with `profile:update`. Creation requires the owner scope's Standard or Org webhook entitlement.

Endpoint URLs must use HTTPS and resolve only to public hosts. Delivery disables redirects, validates and pins resolved addresses, and preserves the original hostname for TLS/SNI/Host. Signing secrets are returned only at create and rotate time; list and delivery-attempt reads omit them.

Delivery attempts are leased atomically by workers. Expired leases are recoverable, active leases cannot be manually retried, and stable delivery IDs let receivers deduplicate retries. Dead-lettered attempts are requeued through the retry route (active endpoints only) — the operational recovery path once a broken receiver is fixed. `DELETE` soft-revokes an endpoint; it does not erase delivery history.
