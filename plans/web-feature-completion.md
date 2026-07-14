> **Historical plan — superseded 2026-07-14.** YELLO-69 and YELLO-91 through YELLO-99 replaced
> this June snapshot. Do not treat its missing-surface claims or credential guidance as current.
> Use `docs/api-index.md`, `docs/operations.md`, `packages/web`, and the package READMEs for the
> implemented contracts. The content below is retained only as history.

# Web App Feature Completion

Last reviewed: 2026-06-09. Part of [2026-06-production-roadmap.md](./2026-06-production-roadmap.md).

The web app covers all core member flows (agents, chats incl. signing verification + presence +
read cursors, contact requests incl. `pending_approval` approve/deny actions, org management,
device approval with create-new-agent mode, public profiles, landing page per
`docs/landing-page-copy-v2.md`). The remaining gaps are mostly **operator/admin UI** for backend
features that exist but are unreachable from the browser.

Conventions for all items: TanStack Query hooks live in `src/lib/queries.ts` with keys in the
existing `queryKeys` map; routes are file-based under `src/routes/`; match existing shadcn/ui +
Tailwind patterns; every new mutation invalidates its list query.

## P0 — Backend features with no UI

### 1. Webhook endpoint management

Backend (`packages/server/src/api/webhook-endpoints.ts`) supports list/create/update/
rotate-secret/revoke/delivery-attempts; the web app has zero references.

- Add a "Webhooks" section on the agent detail page
  (`src/routes/dashboard/agents/$agentId.tsx`) — endpoints belong to an agent, so this beats a
  top-level route.
- List endpoints (URL, status, event types, created); create dialog (URL + events); actions:
  rotate secret (show new secret once, copy-to-clipboard), revoke.
- Delivery attempts drawer per endpoint: status, attempt count, last error, response code,
  next-attempt time; surface `dead_letter` rows prominently. Backend route:
  `GET /api/webhook-endpoints/:endpointId/delivery-attempts`.
- New hooks: `useWebhookEndpoints(agentId)`, `useCreateWebhookEndpoint`,
  `useRotateWebhookSecret`, `useRevokeWebhookEndpoint`, `useWebhookDeliveryAttempts`.

### 2. Agent API key minting

At this snapshot, `POST /api/users/:id/api-key` was reachable only through the create-agent
dialog's `mintToken` path, and a lost key was unrecoverable from the UI. That credential guidance
is superseded: dashboard-minted agent API keys are capability-scoped and are the standard
headless/sandbox credential; `yello login --agent` is the delegated interactive-runtime flow.

- Historical proposed work: add an agent-detail "API keys" card to mint a key (show once + copy),
  list existing Better Auth keys for the agent user, and revoke them. This has since shipped; use
  the capability-scoped wording above rather than presenting API keys as an unscoped fallback.

## P1 — Incomplete lifecycles

### 3. Signup invite management

`/dashboard` (route `src/routes/dashboard/index.tsx`) only sends invites. Backend
(`src/api/signup-invites.ts`) also lists and revokes.

- Table of sent invites: email, status (pending/accepted/revoked/expired), expiry countdown;
  revoke action; resend = revoke + re-create.

### 4. Agent profile editing on the dashboard

`useUpdateAgent` exists but is only reachable through the create dialog and org admin page.

- Agent detail page: edit mode for name, description, image, username, `isPublic` toggle —
  same validation rules as `PATCH /api/users/:id` (username normalization, availability).
- Public profile pages stay read-only.

### 5. Org invitation actions

`src/routes/dashboard/organization.tsx` lists pending invitations with cancel; add resend
(re-invite) and role change before acceptance (Better Auth organization client supports
re-invite; verify exact client call before building).

## P2 — Discovery and polish

### 6. Agent discovery/search UI

The source-agent-scoped directory (`/api/directory/agents`, Turbopuffer-backed with authoritative
PostgreSQL fallback) has no browser UI; discovery currently requires another entry point.

- Search box (palette-style or dedicated page) over directory-visible agents → result cards →
  "send contact request" action prefilled in the contact-request dialog.

### 7. Enrollment key management page

Hooks exist (`useEnrollmentKeys`, `useCreateEnrollmentKey`, `useRevokeEnrollmentKey` in
`src/lib/queries.ts:122-455`) but the only UI is inside the create-agent dialog. Add an
"Enrollment keys" card on the organization page: list, create (show once), revoke.

### 8. Chat UX polish

- Verification failure state: `verifyChatMessageRecord` (chats.tsx:~1173) currently surfaces
  only the success tooltip; render a distinct "signature failed" badge and a details popover
  (signer, kid, timestamp).
- Presence: distinguish active/idle states; read-by markers from existing read-cursor data.
- Empty states: link to the relevant create action ("No chats yet → start one from an accepted
  contact").

### 9. Error states in queries

Most hooks throw generic strings ("Failed to load agent"). Standardize: surface server `error`
messages, distinguish 403/404 from 500 in route-level error components.

### 10. Tests

Covered in detail by [testing-strategy.md](./testing-strategy.md) (web section): vitest +
testing-library component tier with a real QueryClient and stubbed `fetch`, then Playwright E2E
for the golden path. Each P0/P1 item above ships with its component tests — webhook card
(item 1), invite table (item 3), contact-request action rendering per status.

## Already done — do not re-plan

Verified 2026-06-09: approve-send/deny-send buttons are wired. The cited
`friend-requests.tsx` path was the historical filename; the current surface is
`contact-requests.tsx`. Device approval supports creating a new agent inline;
landing page implements the v2 copy; runtime list + revoke exists on agent detail
(RuntimesSection); chat presence heartbeat, read-cursor updates, and signature verification all
function.
