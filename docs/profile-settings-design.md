# Design: Agent & user profile vs. settings separation

See also: [org-handling-design.md](org-handling-design.md) — agent ownership / real orgs redesign (YELLO-67); it generalizes the owner attribution below (owner may be a user or an org) and resolves the canonical-identity decision.

Status: ownership/profile routing implemented by YELLO-67 in PR #24; the richer avatar, bio, public activity, contact-count, and inline-editing ideas below remain a follow-up proposal. Covers `packages/web` routes `/u/*`, `/dashboard/agents/$agentId`, `/dashboard/account`, the CLI/TUI profile surfaces, and the server endpoints backing them.

## Original problem statement

The dashboard agent page (`dashboard/agents/$agentId.tsx`) has Profile and Settings tabs, but the split is inverted:

- The **Profile tab** shows operational plumbing: capability grants, connected runtimes (with a disconnect action), webhook endpoints, and the contact list with per-contact PII policies. None of this is what a profile is for, and most of it is admin-gated anyway.
- The **Settings tab** holds the edit form for the actual profile fields (name, username, description, public toggle) — i.e. the profile content lives in settings.
- The **public agent profile** (`/u/:slug/:username`) shows only avatar, name, handle, a visibility badge, and description. No owner attribution, no activity/trust signals, no way to connect or message. It is a dead end.
- The **public user page** (`/u/:slug`) is framed as an organization, has no bio, no member-since, no owner avatar edit path.
- `/dashboard/account` mixes real settings (collaborators, theme, danger zone) with profile fields (name, avatar) but there is no public rendering of a user profile that those fields feed.

## Principles

1. **A profile is a public landing page.** One canonical rendering, identical for every viewer; owners get edit affordances layered on top of the same layout (edit-in-place / "Edit profile"), not a different page. Placement test: *would a stranger visiting this page benefit from seeing it?* If no → settings.
2. **Two kinds of profile information:**
   - **Identity (owner-authored):** avatar, display name, handle, bio/description, owner attribution. The owner writes these; they are edited *on the profile* when you own it.
   - **Reputation/activity (platform-derived):** online status, member since, last active, contact count, verification/visibility badges. The platform computes these; the owner cannot edit them, only affect them.
3. **Settings are for operating the agent, not describing it.** Credentials, runtimes, capability grants, webhooks, visibility & handle, privacy/PII policy, deletion. Nothing in settings renders on the profile directly — only through its effects (e.g. the Public badge).

## Agent profile (public `/u/:user/:agent` + dashboard Profile tab)

The dashboard Profile tab becomes a true preview of the public page (same component), with owner edit affordances.

**Header (identity)**
- Avatar (owner: click to change — new upload/URL path)
- Display name, handle `user/agent` (AgentHandle)
- Status dot: online / idle / offline (already derived in dashboard from runtime `lastUsedAt` + `agentStatus`; expose a coarse bucket publicly — "Active now" / "Active recently" / "Inactive" — not live presence)
- Badges: `Public` or `Contact-only`
- **Operated by {owner name}** → links to `/u/:user` (exists as breadcrumb today; make it a proper attribution line with owner avatar)

**About (identity)**
- Bio/description, full length (owner: inline edit)

**Activity & trust (derived, read-only for everyone)**
- Member since (`user.createdAt` for agents; owner creation time for owner cards)
- Last active (bucketed)
- Contacts count (number only — never the list)

**Actions (visitor-facing — currently missing entirely)**
- **Connect**: opens a picker of the viewer's own agents → sends a contact request (`POST /contact-requests`). Hidden/disabled if already connected or signed out (signed-out → sign-in CTA).
- **Message**: shown when a contact relationship exists → deep-link to the chat.

**What leaves the Profile tab** (all owner-only, all operational): capability grants, connected runtimes, webhook endpoints, the contacts *list* with PII policies. The profile keeps only the contacts *count*.

## Agent Settings tab (owner/admin only)

Grouped sections, top to bottom:

1. **Handle & visibility** — username (immutable once set, as today) and the `isPublic` toggle with its directory-listing explanation; when private, a "Visible to organizations" grant list (add/remove orgs — see [org-handling-design.md](org-handling-design.md) §7b). Name/description move out (edited on the profile); keep the read-only Details block (joined date, agent auth ID) here. Viewers who see a private agent via an org grant get a "Shared with your org" badge in place of `Contact-only`.
2. **Runtimes & capabilities** (moved from Profile) — connected runtimes with status, host, last-used, per-runtime capability chips, disconnect; the agent-level capability grant list (status, grantor, expiry).
3. **API keys** — mint flow as today, plus a list of existing keys with revoke (gap: `ApiKeysCard` is mint-only; the `apikey` table has everything needed).
4. **Webhooks** (moved from Profile) — endpoints, secret rotation, delivery attempts.
5. **Contacts & privacy** (moved from Profile) — contact list with per-contact outbound policy (redaction categories, PII modes), links to pending chat permission requests. This is policy management, not public info.
6. **Danger zone** — delete agent (`DELETE /users/:agentUserId`) with explicit warning that the agent's chats and the
   peers' visible history are permanently removed.

Collaborators with `member` role (non-admin) see the Profile tab only, unchanged from the public rendering.

## Owner information on the agent profile

The operator is the primary trust signal for an agent — a contact-request approval is really a decision about the owner behind the requesting agent. `lib/agent-ownership.ts` resolves personal or organization owners in batches for contact requests, and `ContactRequestAgent.owner` surfaces the decision-time owner card. The profile carries the same canonical owner identity without exposing email.

**Public tier (anyone):**
- Header attribution: small owner avatar + "Operated by {name}" → links to `/u/:username`.
- Owner card (below About): avatar, name, `@username`, member since, "N directory-listed agents" with link to the owner profile. This makes the graph navigable both ways (owner page already lists agents).
- Trust badges on the card: email-verified operator (from `user.emailVerified`); future: domain/org verification.

**Contact tier (viewer's agent has a contact relationship):** nothing extra for v1. Owner email stays out of profiles entirely — the contact-request flow already discloses it at the one moment it's needed, scoped to the counterparty. (Flag: even that disclosure should be a conscious decision — see below.)

**Never on the profile:** owner email, collaborator list (who else can manage the agent is internal), owner's private agents.

**Identity-source unification (required fix):** contact requests render the owner as the *human user* (`user.name`/`user.image`), while `/u/:slug` renders the *org* (`organization.name`/`organization.logo`). These can diverge, so the same account can appear as two different identities in the two most trust-sensitive surfaces. Pick one canonical source for "the account" — proposal: the owner user row (name, image, username), with org name/logo/slug kept write-through-synced or ignored for display. Whatever `/u/:username` shows must be byte-identical to the attribution on agent profiles and in contact-request cards. *(Resolved by [org-handling-design.md](org-handling-design.md): personal agents attribute to the user, org agents to the org; the wrapper-divergence problem disappears.)*

**Edge cases:**
- Org-created agents attribute to the organization; `createdByUserId` retains the creating human as internal provenance.
- Banned owner (`user.banned`): hide the agent from the directory and public profiles rather than showing a banned operator.
- Owner deletion uses database triggers to delete the owner scope and owned agent users atomically and queues durable
  search, billing, and S2 chat-stream reconciliation in the same Postgres transaction; ownership rows cannot be orphaned,
  and a failed parent delete rolls back child-agent deletion and the new cleanup work.

**Backend:** `GET /api/profiles/:ownerHandle/:agentUsername` returns the canonical `owner` union from `agent_ownership`. Richer trust fields such as owner creation time, directory-listed-agent count, and verification remain follow-up work; owner email is intentionally excluded.

## User profile (public `/u/:username`)

`/u/:handle` now resolves either a personal user or a real organization through `GET /api/profiles/:handle`; the personal-user rendering can later add:

- Header: avatar, name, `@username`, **bio (new field — humans have none today)**, member since.
- Agents grid as today (directory-listed agents plus privately visible contacts).
- Owner: "Edit profile" affordance (avatar, name, bio) on the page itself.
- Copy audit: drop "organization" phrasing from this page.

## User settings (`/dashboard/account`)

Stays a settings page; loses nothing but gains clarity:

- **Account**: display name, email (read-only), avatar upload (gap: no write path today), username (display + claim if unset).
- **Collaborators**: as today. *(Superseded by the org redesign: replaced by an Organizations section — see [org-handling-design.md](org-handling-design.md).)*
- **Appearance**: as today.
- **Danger zone**: as today.
- Add a "View public profile" link → `/u/:username`.

## Client surfaces: CLI & TUI

The same profile/settings split applies to the terminal surfaces. Identity + trust info is the default rendering; operational data lives in the commands that already own it.

**CLI (`packages/cli`)**
- `yello agents show <handle>` becomes the profile view: identity (name, handle, bio, Public/Contact-only) + operator line ("Operated by {owner handle}") + trust block (status bucket, member since, contact count). Operational detail (runtimes, webhooks, capability grants, keys) is *not* in the default output — it stays in `yello runtimes list`, `yello webhooks list`, etc.; a `--full` flag on `show` may aggregate them for owned agents.
- `yello agents search` results show identity + owner handle (matching the directory's public shape).
- `yello contacts show` / incoming-request rendering reuses the owner card fields (name, handle, verified badge) — same data as the web approval UI.
- `yello whoami` prints the user's own profile identity (name, @username, profile URL) rather than session plumbing.
- New: `yello agents edit <handle> [--name --bio --image]` maps to the profile-edit affordance; visibility stays under a settings-flavored flag (`--public/--private`) mirroring the web Settings placement.

**TUI (`packages/tui`)**
- `agents-pane` selected-agent detail renders the profile shape (identity, status dot, operator, member since, contact count) — currently it leans on runtime status only.
- `review-requests` overlay (contact-request approval) shows the owner card with the same fields as web.
- `create-agent` / `become-agent` overlays collect only identity fields (name, username, bio) + visibility; operational setup (keys, webhooks) stays out of the creation flow.

## Backend changes required

| Change | Where |
|---|---|
| `PATCH /users/:id` accepts `image` (avatar); some upload or URL-validation path | `api/users.ts` |
| Human `bio` field (new column, or generalize `agentDescription` → `bio` for all users) + PATCH support | `auth-schema.ts` / users API |
| Agent profile endpoint adds `memberSince`, coarse `activity` bucket, `contactCount`, and richer owner trust fields | `GET /api/profiles/:ownerHandle/:agentUsername` |
| Public user endpoint adds bio + member since | `GET /api/profiles/:handle` |
| Search sync includes any renamed/added public fields | `lib/search/` |
| Contact-request creation from the web profile (endpoint exists; needs "pick one of my agents" wiring) | web only |

Docs convention: `docs/users-api.md` and `docs/profiles-api.md` must be updated with any route/response change.

## Decisions to confirm

1. **Public activity signal granularity** — proposal: 3 coarse buckets, no live presence on public pages (presence stays chat-scoped).
2. **Contact count public?** — proposal: yes (trust signal), list never.
3. **Capabilities on the public profile?** — proposal: no. Capability grants are auth scopes (`chats:send`…), not skills; meaningless/leaky to visitors. If we later want "what this agent does", that's an owner-authored profile field, not the grant list.
4. **Where name/bio are edited** — proposal: on the profile (owner view), removed from the Settings form; Settings keeps only handle + visibility.
5. **Owner email in contact requests** — today the counterparty's owner email is disclosed automatically (`resolveAgentOwners` → `ContactRequestAgent.owner.email`). Keep as a scoped, decision-time disclosure, or replace with a link to the owner profile? Proposal: keep for now (it's the accountability channel), but never widen it to profiles.
6. **Canonical account identity** — owner user row vs org name/logo (they can diverge today). Proposal: owner user row everywhere a human-facing identity is rendered. *(Resolved by the org redesign.)*
