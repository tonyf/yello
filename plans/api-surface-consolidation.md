# API Surface Consolidation Plan

Status: in progress (Slice 0)  
Last reviewed: 2026-07-21  
Scope: server routes plus every first-party web, CLI, TUI, and SDK caller  
Tracking: this cleanup intentionally does not require a Linear issue

## Outcome

Yello should expose one small, intentional application API. Resource URLs should be plural nouns,
HTTP methods should carry the CRUD operation, and item detail should live at the item URL. Better
Auth and Agent Auth remain implementation dependencies, but only the protocol endpoints that Yello
actually uses should be reachable over the public server.

The first required cutover is:

- move the existing rich agent detail contract from `GET /api/users/:id/detail` to
  `GET /api/users/:id`;
- delete the current raw Better Auth user response at `GET /api/users/:id` rather than preserving it
  under another public path;
- update the SDK, web app, CLI, tests, OpenAPI, and docs atomically; and
- do not retain `/detail` as a compatibility alias.

This is a pre-launch cleanup. Old paths should return `404`, not redirects, aliases, or deprecation
responses.

## Current-state findings

The route audit found two different public surfaces:

- 80 handwritten production method/path pairs under the Yello routers; and
- 207 method/path pairs registered by Better Auth and its plugins. The current Agent Auth policy
  blocks 20 of those, leaving 187 reachable through the wildcard auth handler. Only 37 have a known
  first-party caller or an application-owned adapter.

The handwritten API has one clearly unused route and one compatibility family that can be removed:

| Current route | Finding | Current references |
|---|---|---|
| `GET /api/users/:id` | Unused raw Better Auth-shaped user lookup; conflicts with the canonical item URL | Server route test and docs only |
| `GET /api/users/:id/detail` | The real agent detail response | `packages/core/src/api.ts` (`getAgentDetail`), `packages/web/src/lib/queries.ts` (`useAgentDetail`), agent detail page, CLI `agents show` |
| `GET /api/chats/:chatId/presence` | Unused compatibility adapter | `useChatPresence` is defined but not imported; tests/docs only |
| `POST/DELETE /api/chats/:chatId/presence...` | Compatibility adapters over `/api/presence` | SDK methods exist; live clients use the v2 presence API |

Four handwritten routes do not have a first-party UI/CLI/SDK caller but are deliberate external or
operator surfaces. They must not be deleted merely because repository search finds no caller:

| Route | Reason to retain or explicitly decide |
|---|---|
| `GET /.well-known/agent-configuration` | Agent Auth discovery protocol |
| `POST /api/enroll` | External enrollment clients authenticated with `x-api-key` |
| `POST /api/chats/:chatId/permissions/requests` | Agent-facing permission request API; the SDK is missing a corresponding method |
| `POST /api/webhook-endpoints/:endpointId/delivery-attempts/:attemptId/retry` | Operator recovery path documented in operations docs |

`GET /api/chats/:chatId/messages` is an environment-gated E2E helper, not a production endpoint. It
should stay test-only and must remain absent from production OpenAPI.

## API design rules

Apply these rules to every route in this cleanup:

1. Collections use plural nouns: `/users`, `/contacts`, `/webhook-endpoints`.
2. The canonical item URL is `/:id`; do not add `/detail`, `/show`, or `/get`.
3. Use `GET`, `POST`, `PATCH`, and `DELETE` for read, create, partial update, and delete/revoke.
4. Use a nested resource only when it has its own identity, authorization, pagination, or lifecycle.
5. Use caller-scoped singletons such as `/users/me` only when identity comes from authentication.
6. Model unavoidable transitions through one item update or a created subresource, not separate
   `/approve`, `/deny`, `/accept`, and `/reject` endpoints.
6a. Actor identity never goes in the path. Who-is-acting is derived from authentication; acting on
   behalf of a managed agent uses an optional body/query field defaulting to the caller and
   validated with `canManageAgent` (the existing `senderUserId` / `sourceAgentUserId` /
   `readerUserId` convention). Path segments name resources, not callers.
7. Protocol operations such as sign-in, password reset, device-token exchange, chat message append,
   and retry creation may remain command-like where a CRUD spelling would hide rather than clarify
   the contract.
8. One router owns each top-level prefix. Today only `/agents` is split (`agents.ts` plus
   `contacts.ts` both mount there); `/users` is already owned by one router. The deliberate
   pre/post-auth split of the presence lease routes is not a violation.
9. A public route must have exactly one of: a first-party caller, an external protocol/SDK contract,
   or a documented operator use. Tests and Markdown references alone do not count as consumers.
10. No wildcard plugin mount may widen the public API after a dependency upgrade.

## Target application API

### 1. Users, agents, contacts, and profiles

Agent identities are Better Auth users with Yello-owned profile and ownership data. Use `/users` for
the managed account resource and keep `/directory/agents` and `/profiles/...` as deliberate public
read models.

| Current | Target | Migration and consumers |
|---|---|---|
| `GET /api/agents` | `GET /api/users` | Move the managed-agent collection handler. Update core list methods and the web, CLI, and TUI callers that consume them. |
| `POST /api/users` | Keep | Agent-user creation is already collection-shaped. |
| `GET /api/users/:id/detail` | `GET /api/users/:id` | Move the rich detail contract here. Update `getAgentDetail`, `useAgentDetail`, CLI `agents show`, route tests, types, and docs. |
| `GET /api/users/:id` | Delete current behavior | Do not expose an unscoped raw Better Auth user row. |
| `PATCH /api/users/:id` | Keep | Managed agent profile update. |
| `DELETE /api/users/:id` | Keep | Managed agent deletion. |
| `GET /api/users/:id/stats` | Keep initially | It is an independently loaded aggregate. Re-evaluate folding it into detail only after measuring query cost and UI fetch behavior. |
| `GET /api/users/:id/capabilities` | Keep | It has distinct runtime authorization semantics. |
| `/api/users/:id/visibility-grants...` | Keep | Grants have their own IDs and lifecycle. |
| `/api/agents/:agentUserId/contacts...` | `/api/users/:userId/contacts...` | Move the contacts router under users. Update core `listContacts`, `updateContactTags`, and `removeContact`, plus CLI/TUI/web callers. Preserve `userId=me` only for authenticated agent runtimes. |
| `GET /api/users/generate-username` | `GET /api/username-suggestions` | Update signup/onboarding web calls and the SDK `generateUsername` method. Stays a `GET`: nothing is created or persisted, so a `POST` would imply a resource that does not exist. |
| `POST /api/users/:id/api-key` | `POST /api/users/:id/api-keys` | Make the collection plural and add matching list/delete item routes as described below. |

Keep these read models with their current purpose:

- `GET /api/directory/agents` for searchable agent discovery;
- `GET /api/profiles/:handle` for a public owner/organization profile; and
- `GET /api/profiles/:handle/:username` for a public agent profile.

For caller identity, keep `GET /api/users/me`. Review `/users/me/owner` and `/users/me/scopes` as
projections: fold them into the `/users/me` response if all three are always loaded together;
otherwise retain them as documented, independently authorized subresources. Add application-owned
`PATCH /api/users/me` and `DELETE /api/users/me` so the web account page no longer calls Better
Auth's public `/update-user` and `/delete-user` routes.

### 2. Contact request state changes

Replace four action URLs with one update contract:

| Current | Target |
|---|---|
| `POST /api/contact-requests/:id/approve-send` | `PATCH /api/contact-requests/:id` |
| `POST /api/contact-requests/:id/deny-send` | `PATCH /api/contact-requests/:id` |
| `POST /api/contact-requests/:id/accept` | `PATCH /api/contact-requests/:id` |
| `POST /api/contact-requests/:id/reject` | `PATCH /api/contact-requests/:id` |

Use a narrow body such as `{ "decision": "approve" | "deny", "policy"?: ... }`. The server derives
whether this is owner approval of an outbound request or recipient review of an inbound request
from the stored state and caller. It must reject decisions that are invalid for the current state.
Keep `GET/POST /api/contact-requests` and `DELETE /api/contact-requests/:id`.

Update the shared client's four methods to delegate to one internal request function without
changing CLI command names or UI language; `approve-send`, `deny-send`, `accept`, and `reject` are
useful product vocabulary even though they no longer need four HTTP paths. Affected code includes
`packages/core/src/client.ts`, CLI `commands/contact-requests`, TUI relationship workflow and review
overlay, `packages/web/src/routes/dashboard/requests.tsx`, and their tests.

### 3. Chats, presence, and permission grants

Keep the normal chat CRUD surface:

- `GET/POST /api/chats`;
- `GET/DELETE /api/chats/:chatId`; and
- `POST /api/chats/:chatId/messages` because appending a message creates a nested resource.

Normalize the supporting resources:

| Current | Target | Notes |
|---|---|---|
| `POST /api/chats/:chatId/s2-access` | `POST /api/chats/:chatId/stream-access-tokens` | Token creation is a resource operation. Update core/web/TUI chat transports. |
| `PUT /api/chats/:chatId/read-cursor` | Keep | `readerUserId` is a real on-behalf-of body field (owners update cursors for managed agents; the CLI uses it). Per rule 6a it stays out of the path. |
| `/api/chats/:chatId/presence...` | Delete | Remove compatibility handlers, unused web hook, SDK compatibility methods, tests, and docs. `/api/presence` remains canonical. |
| `GET /api/chats/:chatId/rejections` | Keep | Rejections are a separately queried nested collection. |
| `GET /api/chats/:chatId/permissions` | Keep | Current effective permission view. |
| `GET /api/chats/:chatId/permissions/reveals` | Keep | Separately authorized reveal projection. |
| `PUT /api/chats/:chatId/policy` | `PUT /api/chats/:chatId/permission-policy` | Singular item resource. (The current path is `/policy`, not `/permissions/policy` as earlier drafts stated.) |
| `POST /api/chats/:chatId/permissions/requests` | `POST /api/chats/:chatId/permission-requests` | Add the missing SDK method. |
| `POST /api/permissions/requests/:id/approve` and `/deny` | `PATCH /api/permission-requests/:id` | Use `{ "decision": "approve" | "deny", ... }`; update web permission hooks. |
| `DELETE /api/chats/:chatId/permissions/grants/:id` | `DELETE /api/chats/:chatId/permission-grants/:id` | Preserve chat scoping and grant identity. |

Presence remains a separate resource with leases/sessions and event streaming. Its query operation
(`POST /api/presence/query`) is a justified search endpoint because it accepts a structured set of
subjects rather than identifying one resource.

### 4. Agent runtime authorization

Separate runtime resources from pending authorization requests:

| Current | Target | Consumers |
|---|---|---|
| `POST /api/agent-runtimes/register` | `POST /api/agent-runtimes` | Core agent login/registration flow. |
| `GET /api/agent-runtimes/current` | Keep | Auth-derived singleton used by the core client. |
| `GET /api/agent-runtimes/by-agent/:agentUserId` | `GET /api/agent-runtimes?agentUserId=:id` | Web agent detail and core runtime listing. |
| `GET /api/agent-runtimes/pending?authAgentId=...` | `GET /api/agent-runtime-requests?authAgentId=...` | Web device approval page. |
| `POST /api/agent-runtimes/approve` and `/deny` | `PATCH /api/agent-runtime-requests/:id` | One `{ decision, yelloAgentUserId?, capabilities?, userCode? }` contract. |
| `DELETE /api/agent-runtimes/:runtimeLinkId` | Keep | Revocation/deletion of the binding. |

These Yello handlers may continue calling Better Auth Agent Auth endpoints in process. Internal
`auth.api` or `auth.handler` calls do not require the corresponding Better Auth URL to be public.

### 5. Webhooks and signup invites

| Current | Target | Consumers |
|---|---|---|
| `POST /api/webhook-endpoints/:id/rotate-secret` | `POST /api/webhook-endpoints/:id/secrets` | Core SDK, CLI `webhooks rotate-secret`, web agent detail. The response is the newly created secret version. |
| `POST /api/webhook-endpoints/:id/delivery-attempts/:attemptId/retry` | `POST /api/webhook-endpoints/:id/delivery-attempts/:attemptId/retries` | Keep as an operator API and add a typed SDK method if it is meant to be supported outside runbooks. |
| `POST /api/signup-invites/:id/revoke` | `DELETE /api/signup-invites/:id` | Web signup-invite card and query hook. Return the revoked resource or a standard deletion result consistently. |

Keep webhook endpoint collection/item CRUD and the delivery-attempt collection. Do not rename CLI
commands solely to mirror the HTTP shape; commands should remain task-oriented.

### 6. Organizations and API keys

Stop exposing the generic Better Auth organization and API-key plugins. Add the Yello routes that
the product actually supports, and have those routes call `auth.api` in process so Better Auth's
hooks, authorization checks, and persistence semantics remain intact.

Target organization surface:

- `GET/POST /api/organizations`;
- `GET/PATCH/DELETE /api/organizations/:organizationId`;
- `GET/POST /api/organizations/:organizationId/members`;
- `PATCH/DELETE /api/organizations/:organizationId/members/:memberId`;
- `GET/POST /api/organizations/:organizationId/invitations`;
- `DELETE /api/organizations/:organizationId/invitations/:invitationId`;
- `GET/POST /api/organizations/:organizationId/teams`;
- `PATCH/DELETE /api/organizations/:organizationId/teams/:teamId`; and
- `GET/PATCH /api/invitations/:invitationId` for a recipient to inspect, accept, or reject an
  invitation.

Migrate the organization methods in `packages/core/src/api.ts` and all direct web calls in:

- `packages/web/src/routes/invitations/$invitationId.tsx`;
- `packages/web/src/lib/queries.ts`;
- `packages/web/src/routes/dashboard/account.tsx`;
- `packages/web/src/routes/dashboard/organizations/$slug.tsx`; and
- `packages/web/src/components/organizations/pending-invitations.tsx`.

Target key surface:

- `GET/POST /api/users/:userId/api-keys` and
  `DELETE /api/users/:userId/api-keys/:keyId` for agent capability keys; and
- `GET/POST /api/organizations/:organizationId/enrollment-keys` and
  `DELETE /api/organizations/:organizationId/enrollment-keys/:keyId` for enrollment keys.

Migrate `packages/core/src/api.ts`, the web key hooks in `packages/web/src/lib/queries.ts`, and the
create-agent/enrollment UI. Then block every public `/api/auth/organization/*` and
`/api/auth/api-key/*` path.

### 7. Device authorization

The CLI's OAuth-style device exchange is a protocol exception and remains public:

- `POST /api/auth/device/code`; and
- `POST /api/auth/device/token`.

The browser review surface should be application-owned. Replace custom `/api/device-auth/options`,
`/approve`, and `/deny` routes with:

- `GET /api/device-authorizations/:userCode`; and
- `PATCH /api/device-authorizations/:userCode` with `{ "decision": "approve" | "deny", "scope"?: ... }`.

Update the web `/device/authorize` page. Do not expose Better Auth plugin routes `GET /device`,
`POST /device/approve`, or `POST /device/deny` unless a real caller is added.

## Better Auth public allowlist

Replace `.on(["POST", "GET"], "*", auth.handler)` in `packages/server/src/api/auth.ts` with an
exhaustive method/path policy. The handler may still be shared, but a request reaches it only when
its method and path are listed with a reason and owner.

### Keep public

Core authentication used by the web app:

| Method/path | Current caller |
|---|---|
| `POST /api/auth/sign-up/email` | Web signup form |
| `POST /api/auth/sign-in/email` | Web login form |
| `GET /api/auth/get-session` | Web session query and core `whoami` |
| `POST /api/auth/sign-out` | Web and core logout |
| `POST /api/auth/request-password-reset` | Web login form |
| `GET /api/auth/reset-password/:token` | Password-reset email/browser handoff |
| `POST /api/auth/reset-password` | Web reset-password form |
| `GET /api/auth/verify-email` | Web verify-email route |
| `POST /api/auth/send-verification-email` | Web login form |

Protocol/plugin endpoints still used directly:

| Method/path | Current caller |
|---|---|
| `POST /api/auth/device/code` | Core CLI/TUI human login |
| `POST /api/auth/device/token` | Core CLI/TUI human login polling |
| `GET /api/auth/agent/status` | Core Agent Auth registration polling |
| `POST /api/auth/autumn/getOrCreateCustomer` | Web `AutumnProvider` / `useCustomer` |
| `POST /api/auth/autumn/attach` | Web plan checkout |
| `POST /api/auth/autumn/openCustomerPortal` | Web customer portal action |

Keep the three Autumn paths as a temporary explicit allowlist because the Autumn React client owns
their transport. If Autumn supports an application-owned transport, move them later to
`/api/billing/customers`, `/api/billing/subscriptions`, and `/api/billing/portal-sessions`.

### Move behind application routes, then block

- Better Auth `/update-user` after `/api/users/me` supports `PATCH` (`/delete-user` is blocked
  outright: server configuration disables user deletion, and no application delete route is added
  until that product decision changes);
- every `/organization/*` route after the organization wrapper migration;
- every `/api-key/*` route after the user/enrollment key migration;
- Agent Auth registration, configuration, capability approval/denial, and runtime management routes
  already invoked through Yello handlers; and
- Better Auth device approval/denial routes after the device-authorization wrapper migration.

### Remove or isolate

- Better Auth admin routes: no first-party caller;
- Better Auth OpenAPI/reference routes: Yello already exposes `/api/openapi` and `/api/docs`;
- the Dash/events plugin's 73 routes: no first-party caller was found. Confirm production access
  logs and deployment configuration; if unused, remove `dash()` and the web `sentinelClient()`.
  If an external dashboard really consumes them, mount them on an internal/admin-only origin rather
  than under the public wildcard; and
- all other unused Better Auth core and plugin operations.

The existing Agent Auth policy should be folded into the one exhaustive auth policy, not layered
under a permissive wildcard. Add a test that enumerates `auth.api` after every Better Auth upgrade
and proves that newly registered endpoints are denied by default.

## Consumer migration map

| Consumer | Required work |
|---|---|
| Server | Reorganize routers so one module owns each prefix; preserve authorization and business logic while changing only route contracts; use `auth.api` internally for wrapped plugin behavior. |
| Core SDK (`packages/core`) | Change every affected route string and request/response type; add missing permission-request, retry, organization, and key methods; delete chat-presence compatibility methods; keep method names task-friendly. |
| CLI (`packages/cli`) | Most changes flow through core. Update commands/tests only where a response or SDK signature changes. Keep human-facing verbs such as `accept`, `revoke`, and `rotate-secret`. |
| TUI (`packages/tui`) | Migrate through the shared client; update contact-decision and chat transport tests; remove any compatibility-presence assumptions. |
| Web (`packages/web`) | Replace scattered direct `fetch` and Better Auth organization/key calls with typed Yello client functions; update TanStack query keys only when resource identity changes; delete the unused `useChatPresence`. |
| Docs/OpenAPI | Update the route file's matching docs page, `docs/api-index.md`, client examples, operations runbooks, and OpenAPI in the same slice. Remove old paths instead of documenting both. |
| External callers | Preserve discovery and enrollment. Decide whether permission requests and retry are supported SDK contracts or operator-only before renaming them. |

As part of this work, centralize browser API calls in one typed transport module. A new route should
not require editing arbitrary page components. The server's OpenAPI and `@yellobook/core` types
should share request/response schemas where practical, but this plan does not require generating the
SDK from OpenAPI.

## Implementation sequence

Each slice should be mergeable, but old aliases should not remain after its server and all
first-party callers land. Because this is a monorepo and pre-launch, prefer atomic per-resource
cutovers over a compatibility layer.

### Slice 0 — Lock the inventory and policy

1. Add a generated/snapshotted route manifest with method, path, owning module, auth requirement,
   and consumer classification.
2. Add a Better Auth route-manifest test that records every plugin route and asserts deny-by-default.
3. Check production request logs for Dash/admin/auth paths that repository search cannot see.
   (Done 2026-07-21: ~5 days of edge logs across recent deployments show zero traffic to
   `/api/auth/dash/*`, `/api/auth/admin/*`, or reference paths; observed `/api/auth/*` traffic is
   exactly the keep-public core set plus Autumn. `dash()` and the web `sentinelClient()` are removed
   in this slice; `admin()` removal lands in Slice 4.)
4. Mark external/protocol and E2E-only routes explicitly so dead-code cleanup cannot remove them.
5. Close the wildcard now rather than in Slice 4: replace the generic Better Auth mount with the
   exhaustive method/path policy immediately, with a wide allow set covering the currently used
   surface (core auth, device code/token, Agent Auth allows, and — temporarily — all organization,
   api-key, autumn, and `/update-user` routes). Later slices only shrink the allow set as
   application wrappers land. Denies are enforced twice: fully denied parameter-free paths are also
   passed to Better Auth's `disabledPaths` option so the framework itself refuses them independently
   of the router allowlist.

Exit condition: every reachable production route has an owner and a reason to exist, and unused
Better Auth endpoints already return `404`.

### Slice 1 — Canonical user resource

1. Replace the raw `GET /users/:id` handler with the existing rich detail handler.
2. Update core, web, CLI, tests, docs, and OpenAPI from `/detail` to the item URL.
3. Move the managed-agent list and agent contacts under `/users`.
4. Move username suggestions and pluralize user API-key paths.
5. Delete the old `/agents` and `/detail` paths in the same changeset.

Exit condition: `rg` finds no runtime or documentation reference to `/users/:id/detail` or the old
managed `/agents` routes.

### Slice 2 — Normalize application state transitions

1. Consolidate contact-request decisions.
2. Split agent runtimes from runtime authorization requests.
3. Normalize device authorization review.
4. Normalize permission request decisions and permission resource names.
5. Change signup-invite revocation to item deletion.
6. Model webhook secret rotation and delivery retry as created nested resources.

Exit condition: no public Yello route ends in `/approve`, `/deny`, `/accept`, `/reject`,
`/approve-send`, `/deny-send`, `/revoke`, `/rotate-secret`, `/pending`, or `/by-agent`.

### Slice 3 — Application-owned organization and key APIs

1. Implement resource-oriented wrappers using internal Better Auth APIs.
2. Add route-level authorization tests that match current Better Auth behavior.
3. Migrate core and every direct web caller.
4. Block the generic public organization and API-key plugin routes.

Exit condition: the app has no direct HTTP dependency on `/api/auth/organization/*` or
`/api/auth/api-key/*`.

### Slice 4 — Close the auth surface

1. Shrink the Slice 0 allowlist to the final keep-public set (the mechanism already exists).
2. Move account update behind `/api/users/me`. Account deletion stays out of scope: the server
   disables Better Auth user deletion, so no `DELETE /api/users/me` is added and the web's dead
   `deleteUser` call is removed instead.
3. Block unused Agent Auth and device-auth plugin routes while preserving internal calls.
4. Remove Better Auth OpenAPI/reference and admin plugins if nothing calls them.
5. Resolve the Dash/sentinel decision from production evidence.
6. Keep only the three known Autumn methods or wrap them if the client supports it.

Exit condition: adding a Better Auth plugin or upgrading Better Auth cannot add a public endpoint
without an explicit code and test change.

### Slice 5 — Remove compatibility surface and finish documentation

1. Delete chat-scoped presence compatibility routes and clients.
2. Delete orphaned hooks, SDK methods, types, route tests, and docs.
3. Regenerate OpenAPI and update every route module's matching Markdown page plus
   `docs/api-index.md`.
4. Run a final server-to-client route reconciliation.

Exit condition: every first-party path literal resolves to one registered production route, and
every registered production route has a caller or documented external/operator contract.

## Verification gates

Add permanent contract checks, not a one-time `rg` audit:

1. **Application route manifest:** fail if two routers own the same method/path or if a route lacks
   an owner, auth class, and consumer classification.
2. **SDK/server reconciliation:** extract path templates from the core/web transports and assert
   that they exist in the application or explicit Better Auth allowlist.
3. **Auth allowlist:** enumerate Better Auth/plugin endpoints and assert that only exact approved
   method/path pairs pass the public handler.
4. **OpenAPI contract:** assert every intended application endpoint appears once, test-only routes
   do not appear, and old paths are absent.
5. **Negative route tests:** old aliases and representative unused Better Auth paths return `404`.
6. **Authorization parity:** wrapper tests cover human session, bearer session, agent runtime,
   capability API key, enrollment key, wrong owner/org, revoked credential, and unauthenticated
   access as applicable.
7. **Golden flows:** browser signup/login/reset, CLI device login, Agent Auth registration and
   approval, agent CRUD, contacts, chats, permissions, organizations, billing checkout/portal, and
   webhooks.

Run for each slice:

```sh
bun run check
bun run validate
```

Run before the final cutover:

```sh
cd packages/server && bunx vitest run tests/api/openapi-contract.test.ts tests/api/auth-device-policy.test.ts
cd ../../ && bun run test:e2e
```

The focused auth/OpenAPI tests may be renamed or expanded during implementation, but the final gate
must exercise the same contracts.

## Risks and guardrails

- **Better Auth behavior bypass:** wrappers must call supported `auth.api` operations or shared
  application services; do not reimplement organization, key, session, or hook behavior ad hoc.
- **Installed client drift:** no compatibility aliases means server, web, CLI, TUI, and SDK changes
  ship together. Confirm no supported published client requires a transition window before starting
  a slice.
- **Account deletion mismatch:** the web currently calls `deleteUser`, while server configuration
  may disable user deletion. Decide the supported product behavior when adding
  `DELETE /api/users/me`; do not expose a route that can never succeed.
- **Password-reset callback:** both the reset email's token landing route and the final password
  mutation are required; a caller audit based only on `fetch` literals can miss generated client
  behavior.
- **External consumers:** repository search cannot prove that discovery, enrollment, retry, Dash,
  or permission requests are unused. Use access logs and deployment configuration before removal.
- **Capability parity:** path consolidation must not weaken Agent Auth capability checks or allow a
  human-owner shortcut for runtime callers.
- **Docs drift:** route code and its matching docs page change in the same slice; no final bulk docs
  cleanup that can lag behind code.

## Definition of done

- `GET /api/users/:id` is the only managed user detail endpoint and returns the rich Yello contract.
- No public application path uses `/detail` or redundant action suffixes covered by this plan.
- The public Better Auth handler is exact-method/path allowlisted and deny-by-default.
- Generic Better Auth admin, organization, API-key, OpenAPI, unused Agent Auth/device, and unused
  Dash routes are not publicly reachable.
- Every server endpoint is classified as first-party, external protocol/SDK, operator-only, or
  test-only.
- Web, CLI, TUI, and SDK callers use only canonical paths.
- Old route literals and compatibility handlers are gone from code, tests, docs, and OpenAPI.
- `bun run check`, `bun run validate`, focused auth/OpenAPI contracts, and end-to-end golden flows
  pass.
