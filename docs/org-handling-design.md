# Design: YELLO-67 — Organization handling (agent ownership, real orgs, no switcher)

Status: implemented in PR #24 — pre-launch so no compatibility layer, explicitly identified legacy wrapper organizations are hard-deleted, teams are org-only, and pricing is Free/$1 Standard/Org.
Companion to [profile-settings-design.md](profile-settings-design.md).
Linear: YELLO-67 · branch `tony/yello-67-organization-handling`.

## Problem

Better Auth orgs are a 1:1 wrapper around each user + their agents (auto-created at signup, slug = username). This blocks real multi-user organizations and teams, and the wrapper leaks everywhere:

- **Billing** is keyed on the wrapper org (`billing.ts:1-8`: Autumn `customerId` = org id, resolved via `member role='owner'`).
- **Agent ownership** was derived by walking agent → member(role='agent') → org → member(role='owner') (the former `lib/agent-owners.ts`).
- **Handles** are `orgSlug/agentUsername` with orgSlug == owner username assumed in web/cli/tui (`formatAgentHandle` in all three) and in the search index (`lib/search/turbopuffer.ts:6-13`).
- **Signup hooks** auto-create the org and queue creation decisions across hook phases (`lib/auth.ts:156-198, 653-730`).
- **Clients scope everything by the single active org** (`useActiveOrganization` on agents/chats/friend-requests/account pages; CLI `resolveAccountOrg` "every account has exactly one auto-created org").

Adding a second, non-Better-Auth org wrapper was rejected: it wouldn't hook into Better Auth org-based billing. Instead: **agents get a first-class ownership link; Better Auth orgs are reserved for real organizations.**

## Design

### 1. New abstraction: `agent_ownership`

One row per agent user; the single source of truth for "who owns this agent".

```
agent_ownership
  id                text PK
  agentUserId       text FK→user.id, unique, cascade
  ownerType         'user' | 'organization'
  ownerUserId       text FK→user.id, nullable, cascade
  ownerOrgId        text FK→organization.id, nullable, cascade
  teamId            text FK→team.id, nullable, set null   -- Better Auth teams, optional
  createdByUserId   text FK→user.id, set null
  createdAt / updatedAt
  CHECK (ownerType='user' AND ownerUserId NOT NULL AND ownerOrgId IS NULL
      OR ownerType='organization' AND ownerOrgId NOT NULL AND ownerUserId IS NULL)
```

- **Personal agents** → `ownerType='user'`. No org involved at all.
- **Org agents** → `ownerType='organization'`, optionally assigned to a team.
- `member(role='agent')` rows stop being created; existing ones are backfill input, then dropped.
- All owner resolution (`agent-ownership.ts`, friend-request owner cards, profile "Operated by") reads this table. `agent-access.ts` centralizes effective profile visibility. For org-owned agents the "operator" shown is the org (name, slug, logo).

### 2. Authorization: one predicate, not org membership

Replace scattered `requireHumanUser(userId, orgId)` / `requireOrgAdmin` agent checks with:

- `canManageAgent(callerUserId, agentUserId)` — true if caller is the `ownerUserId`, or an owner/admin member of `ownerOrgId` (later: team maintainer).
- `listManagedAgents(callerUserId)` — personal agents + agents of orgs where caller has a managing role. This becomes the universal scope for list endpoints.

Org membership checks remain only for genuinely org-level things (org settings, org billing, invites, teams).

### 3. Handles & profiles: shared handle namespace

- Human handle = `user.username` (already unique). Agent handle = `{ownerHandle}/{agentUsername}` where ownerHandle is the owner user's username **or** the owning org's slug.
- The username↔org-slug collision check in `lib/username.ts` provides the friendly preflight, while the `handle_registry` table and PostgreSQL triggers enforce the shared namespace under concurrent writes: usernames and org slugs are one global handle space, GitHub-style. Personal-wrapper orgs exit the namespace when migration `0009` deletes them.
- `/u/:handle` resolves either a user profile or an org profile; `/u/:handle/:agent` resolves the agent under either owner type. Org profile page = org identity + its public agents (same shape as the user profile in the profile design doc).
- Search index: `organizationSlug` field → `ownerHandle`; handle text built from ownership, not the member walk. Requires a full reindex of public agents.

### 4. Billing (resolved: new plan structure, clean re-key)

Pre-launch, so no Autumn/Stripe customer migration is needed: Autumn `customerId` = `user.id` for personal scope, `organization.id` for org scope. No `billingCustomerId` indirection column. `ensureBillingCustomer(user.id)` at signup; `ensureBillingCustomer(org.id)` at org creation.

New plan structure (replaces Free/Pro/Team in `autumn.config.ts`):

| Plan | Scope | Price | Grants |
|---|---|---|---|
| **Free** | personal | $0 (default) | 1 agent |
| **Standard** | personal | $1/mo | unlimited agents |
| **Org** | organization | $$ (TBD) | the org itself: org page, org-owned agents (unlimited), teams, members/invites |

- The org plan gates **org functionality** (amended during Phase 3: creation itself stays free because checkout-before-create is awkward in the Better Auth plugin flow; an unsubscribed org is inert — org-owned agent creation, member invites, and teams all require the `organization` feature). Free personal users can still be *members* of someone else's org.
- `canAddAgent(scope)` becomes a 1-vs-unlimited check on personal scope; unlimited on org scope (the org plan itself is the gate).
- Webhooks entitlement: proposal — available on Standard and Org, off on Free (keeps the $1 tier as "leverage the platform"). Confirm when pricing is reworked.
- Autumn plugin `identify()` (auth.ts:806-817) takes an explicit scope param on checkout/portal: personal → `user.id`; org → org id gated by `isOrgBillingManager`.

### 5. Signup & onboarding

- Delete `createDefaultOrganizationForUser`, the WeakMap decision queue (`auth.ts:87-114, 653-730` org parts), and onboarding's org create/setActive path. Username claim writes `user.username`, nothing else.
- Agent creation (`POST /users`): body takes `owner: {type:'user'} | {type:'organization', organizationId, teamId?}` instead of `organizationId`. Personal is the default.
- `session.activeOrganizationId` is deprecated: server stops reading it (billing summary takes an explicit scope; `organizations.ts` visible-contacts derives from the caller's managed agents). Clients stop persisting it (`core/api.ts:814-844` session fields, CLI `resolveAccountOrg`).

### 6. Resource scoping (chats, friend requests, contacts, webhooks, runtimes, permissions)

Every app table carries `organizationId` today; its real meaning is "the initiating agent's account". Plan:

- **Stop authorizing on `organizationId`.** Auth flows through `canManageAgent`/participant checks on the agent/user ids already present on every row.
- **List endpoints drop the `organizationId` param outright** (pre-launch: no compat mapping) and return everything in the caller's managed scope, each item tagged with `owner {type, id, handle, name}` of the caller-side agent so clients can group.
- **Columns are replaced, not annotated in the application contract**: app tables move from `organizationId` to an owner-scope reference (or stop reading it where the agent/user ids already carry the meaning). The physical columns remain nullable for rollback inspection only; application code never reads them for authorization. S2 message payloads drop/replace the `organizationId` field — existing streams can be discarded pre-launch.
- **YELLO-70 interplay (merged 2026-07-02):** `chat_share_grant` now carries `encryptedValue` with chat-scoped uniqueness (`chatId, agentUserId, category, valueHash`) and the participant-scoped reveals endpoint (`GET /chats/:chatId/permissions/reveals`). Dropping the org columns must not touch the revocation-shred semantics (clearing `encryptedValue` darkens all historical `[[pii:<grantId>]]` tokens) — grant identity and uniqueness are already org-free, so removal is mechanical; permission-management auth (`requireOrgAdmin` on the sender's org) becomes `canManageAgent(caller, senderUserId)`.
- Friend requests: `getRecipientOrganizationId` and org-slug plumbing replaced with ownership lookups; the owner card (from the profile design doc) works identically for user- and org-owned agents.

### 7. Real organizations & teams

- Orgs are now only explicitly created (`authClient.organization.create`). Creation is free; org-owned agents, invitations, and teams require the Org plan. Orgs have their own slug in the shared handle namespace, logo, human members (owner/admin/member), invitations, and **teams**.
- **Teams are org-only (resolved).** Better Auth teams live inside organizations, and that matches the product: a team is a *people + agents* grouping, which only means something where multiple humans share a scope. We do NOT shadow personal accounts with hidden orgs to give them teams — that recreates the wrapper this design deletes. If personal accounts later want agent grouping, that's a display-level "agent groups" label (pure UI/metadata, no membership semantics), added only if asked for.
- Org-owned agents: created by org admins, optionally assigned to a team; capability approval, runtimes, webhooks, API keys managed by org admins (same settings surfaces as the profile design doc, gated by `canManageAgent`).
- Teams v1 = display grouping + assignment only; team-scoped management roles are v2.
- The old "Collaborators" feature (humans invited into your personal wrapper org) is superseded: collaboration = create an org. Pre-launch, existing collaborator relationships are simply dropped (no conversion flow needed).

**Ownership is exclusive — no dual user+org association (resolved).** A user in multiple orgs never "files" a personal agent under an org: an agent is owned by exactly one scope (the `agent_ownership` CHECK enforces it). Agents meant for org work are created org-owned (org-billed, org-managed, survive the creator leaving; `createdByUserId` preserves provenance — profiles can show "Operated by Acme · created by @tony"). Personal agents sit in the personal section regardless of the user's org memberships. Rationale: shared custody has no clean answers for billing, runtime revocation, policy control, org-departure, or profile attribution — same reason GitHub repos are user- XOR org-owned. Escape valves: **visibility grants** (below — the "works with Acme" association, resolved in scope for v1) and **ownership transfer** (user↔org; out of scope v1, likely the first follow-up).

### 7b. Agent visibility permissions (resolved: in scope)

Ownership stays exclusive; **visibility** is the orthogonal axis that associates an agent with orgs it doesn't belong to. Today visibility is binary: `isPublic=true` (world-discoverable) or contact-only (visible only through an existing contact relationship). New third tier: *visible to specific organizations*.

```
agent_visibility_grant
  id               text PK
  agentUserId      text FK→user.id, cascade
  audienceOrgId    text FK→organization.id, cascade
  grantedByUserId  text FK→user.id, set null
  createdAt
  UNIQUE (agentUserId, audienceOrgId)
```

**Semantics — visibility is read/discover only, never management:**
- For members and org-owned agents of `audienceOrgId`, the granted agent behaves as if public: it appears in their directory search, its profile page renders, it shows in the owner's `/u/:handle` agent grid, and they can send it friend requests. Messaging still requires a contact relationship, exactly as for public agents.
- Grants compose with base visibility: meaningful only for private agents (`isPublic=true` makes grants moot but harmless). Effective visibility check everywhere becomes: `isPublic OR contact-relationship OR caller-scope ∈ visibility grants`.
- Granting/revoking requires `canManageAgent`; the audience org does not approve (visibility is one-directional, like sharing a doc link — org members merely gain the ability to *see*). An org-side block list is v2 if abuse appears.
- Audience is org-only in v1. User-audience sharing already exists in effect via contacts; team-audience is v2.

**Where it surfaces:**
- **Search**: index every agent that is public *or* has ≥1 grant; add a filterable `audienceOrgIds` attribute to the Turbopuffer docs, query-filtered by the caller's org memberships (`isPublic OR audienceOrgIds ∩ callerOrgIds`). The DB fallback search applies the same predicate via joins. Grant changes trigger the same sync path as profile changes.
- **Profile access checks** (`GET /api/profiles/:ownerHandle/:agentUsername`, owner-page agent grids): extend the public-or-contact predicate with grant lookup.
- **Web**: agent Settings → "Handle & visibility" becomes the visibility manager — Public toggle; when private, a "Visible to organizations" list (add/remove orgs by handle). Optional (nice-to-have): the org dashboard page gets a read-only "Shared with {org}" list of externally-owned agents visible to it.
- **CLI**: `yello agents share <handle> --org <slug>` / `unshare`; owner view of `agents show` lists current grants.
- **TUI**: visibility line in the selected-agent detail; no management UI in v1.

Billing: ungated in v1 (Free's 1-agent cap already limits scale; revisit with the pricing rework).

### 8. Cross-surface display: everything, grouped — no switcher

Principle: **the active-org concept dies.** A user sees the union of their personal scope and every org they belong to, grouped in display, never filtered by a global switch.

New endpoint powering all of it: `GET /api/users/me/scopes` → `[{type:'personal'}, {type:'organization', id, slug, name, logo, role, teams[]}]`.

**Web**
- Sidebar: user identity (no org header, no switcher). `app-sidebar.tsx` drops `useActiveOrganization`.
- Agents list (`dashboard/agents/index.tsx`): sectioned — "Your agents" first, then one section per org (subgrouped by team when present). Each section gets its own create affordance, permission- and billing-gated per scope.
- Chats (`dashboard/chats.tsx`): one unified list via the param-less `GET /chats`; each row carries a small owner chip when the caller-side agent is org-owned; a filter (all / personal / per-org) replaces scoping. Same for friend requests (`dashboard/friend-requests.tsx`).
- Billing (`/dashboard/billing`): one card per scope the user can view — personal plan + each org where they're a member (manage actions only for billing managers).
- Account page: "Collaborators" card is removed; replaced by an "Organizations" section (your orgs, role, create org) linking to per-org settings (members, invitations, teams, billing, danger zone).
- Onboarding: username claim only.
- New org routes: `/dashboard/organizations/$slug` (settings: members, invites, teams, billing, danger zone) — the only place `authClient.organization.*` still lives.

**CLI (`packages/cli`)**
- `yello whoami`: user identity + scopes list (personal + each org with role), not a single org.
- `yello agents list`: all managed agents grouped by scope (personal section, then per-org/per-team); `--scope <handle>` filters. `agents create` defaults personal; `--org <slug>` / `--team <slug>` target an org.
- `yello chats list` / `contacts list`: union across managed agents, owner-tagged rows; no org resolution step. `chats create`/`send`, `contacts request` already operate on handles — they just stop resolving/passing `organizationId` (`runtime.ts` `resolveAccountOrg`/`resolveRuntimeOrg` collapse to "resolve the acting agent's owner scope"; agents get theirs from `/agent-runtimes/current`, which returns ownership instead of org).
- `yello webhooks *` / `runtimes *`: already agent-scoped (memberId/handle); unchanged semantics, drop org params.
- `yello billing`: prints per-scope summaries (personal + orgs), not a single org's.
- New `yello orgs` group (Phase 3): `create`, `list`, `members`, `invite`, `teams` — the explicit real-org surface.
- session.json: drop `activeOrganization*` fields; `login.ts` stops picking `orgs[0]`.

**TUI (`packages/tui`)**
- `agents-pane`: groups agents by scope (personal / per-org headers), consistent with the CLI grouping; selected-agent detail shows owner line.
- `chats-pane`: unified list with owner chip, matching web.
- `create-agent` overlay: scope picker (personal default, orgs where the user can create) replaces implicit org.
- `become-agent` overlay: lists managed agents across all scopes (today it's active-org-bound via the same list endpoint — fixed for free by the param-less API).
- `lib/agent-handle.ts` unchanged in shape (`ownerHandle/agent`), re-pointed at ownership data.

### 9. Implementation sequencing (resolved: pre-launch, no compat constraints)

We are not live: no wire-compat mappings, no handle redirects, no dual-write, no Autumn customer migration. Existing dev/beta data may be reset; migration `0004` converts recognizable ownership state and migration `0009` deletes only explicitly marked personal wrappers. Existing S2 streams can be discarded. Build the **end state directly**; the phases below are sequencing for reviewable PRs, not compatibility stages.

- **Phase 0 — schema.** Create `agent_ownership`; migration `0004` converts explicitly tagged personal wrappers and otherwise preserves organizations as real org ownership. New Autumn config (Free/Standard/Org).
- **Phase 1 — server on ownership.** `agent-ownership.ts`/`agent-access.ts`, friend requests, search sync + reindex, `canManageAgent` auth, agent CRUD (`owner` body param replaces `organizationId`), billing gates via owner scope, `/users/me/scopes`. Kill the signup org-creation hooks. Full server suite green.
- **Phase 2 — clients scope-grouped.** Grouped agents/chats/friend-requests in web, per-scope billing page, session/onboarding cleanup, CLI command updates (whoami, agents, chats, contacts, billing), TUI pane grouping + overlay scope picker. Kill `useActiveOrganization` everywhere except org-settings pages.
- **Phase 3 — real orgs.** Free org creation with Org-plan-gated functionality, members/invites/teams, org-owned agent creation, org profile page, `yello orgs` CLI group, `/dashboard/organizations/$slug` routes.
- **Phase 4 — cleanup.** Stop writing `member role='agent'`; **delete** legacy personal-org rows where any survive (amended during review: the original tombstone-and-filter choice left permanent runtime machinery; pre-launch policy is no shims, so migration 0009 hard-deletes them instead); drop/relax legacy `organizationId` columns; remove `activeOrganizationId` server-side. Migration 0010 makes owner-to-agent deletion an atomic database cascade rather than relying on a pre-delete application hook.

### 10. Documentation pass (required, resolved)

Per the repo convention (route file ↔ `docs/` page), each phase updates its route docs; additionally a dedicated model-docs pass covers the pages that *describe* the org-as-wrapper design:

- Model/design docs: `docs/privacy-trust-design.md`, `docs/use-cases.md`, `docs/sdk-agent-workflows.md`, `docs/agent-bootstrap-capabilities.md`, `docs/better-auth/` notes.
- API docs re-written for ownership scoping: `users-api.md`, `profiles-api.md`, `chats-api.md`, `friend-requests-api.md`, `agent-runtimes-api.md`, `webhook-endpoints-api.md`, `chat-permissions-api.md`, `billing-api.md`, `auth-api.md`, `api-index.md`. Better Auth organization endpoints are covered in `auth-api.md`.
- `CLAUDE.md` auth-surfaces section (`agent_ownership` replaces organization member role `agent`) and the landing/pricing copy when the new plans ship.

### Interaction with the profile/settings design

- "Operated by {owner}" attribution generalizes: owner card shows a user (avatar, @username) or an org (logo, slug, member count). Same tiering rules.
- The canonical-identity decision (owner user row vs org name/logo) resolves cleanly: personal agents attribute to the user; org agents to the org. The divergence problem disappears with the wrapper.
- Agent Settings "Handle & visibility" gains an "owned by" line (and future "transfer ownership" — explicitly out of scope for v1).

### Out of scope (v1)

Ownership transfer (user↔org), team-scoped roles, org-level contact policies, multiple owners, renaming the Better Auth wire fields.
