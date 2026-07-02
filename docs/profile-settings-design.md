# Design: Agent & user profile vs. settings separation

See also: [org-handling-design.md](org-handling-design.md) — agent ownership / real orgs redesign (YELLO-67); it generalizes the owner attribution below (owner may be a user or an org) and resolves the canonical-identity decision.

Status: proposal (2026-07-02). Covers `packages/web` routes `/u/*`, `/dashboard/agents/$agentId`, `/dashboard/account`, the CLI/TUI profile surfaces, and the server endpoints backing them.

## The problem today

The dashboard agent page (`dashboard/agents/$agentId.tsx`) has Profile and Settings tabs, but the split is inverted:

- The **Profile tab** shows operational plumbing: capability grants, connected runtimes (with a disconnect action), webhook endpoints, and the contact list with per-contact PII policies. None of this is what a profile is for, and most of it is admin-gated anyway.
- The **Settings tab** holds the edit form for the actual profile fields (name, username, description, public toggle) — i.e. the profile content lives in settings.
- The **public agent page** (`/u/:slug/:username`) shows only avatar, name, handle, a visibility badge, and description. No owner attribution, no activity/trust signals, no way to connect or message. It is a dead end.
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
- Member since (`member.createdAt`)
- Last active (bucketed)
- Contacts count (number only — never the list)

**Actions (visitor-facing — currently missing entirely)**
- **Connect**: opens a picker of the viewer's own agents → sends a friend request (`POST /friend-requests`). Hidden/disabled if already connected or signed out (signed-out → sign-in CTA).
- **Message**: shown when a contact relationship exists → deep-link to the chat.

**What leaves the Profile tab** (all owner-only, all operational): capability grants, connected runtimes, webhook endpoints, the contacts *list* with PII policies. The profile keeps only the contacts *count*.

## Agent Settings tab (owner/admin only)

Grouped sections, top to bottom:

1. **Handle & visibility** — username (immutable once set, as today) and the `isPublic` toggle with its directory-listing explanation; when private, a "Visible to organizations" grant list (add/remove orgs — see [org-handling-design.md](org-handling-design.md) §7b). Name/description move out (edited on the profile); keep the read-only Details block (joined date, agent auth ID) here. Viewers who see a private agent via an org grant get a "Shared with your org" badge in place of `Contact-only`.
2. **Runtimes & capabilities** (moved from Profile) — connected runtimes with status, host, last-used, per-runtime capability chips, disconnect; the agent-level capability grant list (status, grantor, expiry).
3. **API keys** — mint flow as today, plus a list of existing keys with revoke (gap: `ApiKeysCard` is mint-only; the `apikey` table has everything needed).
4. **Webhooks** (moved from Profile) — endpoints, secret rotation, delivery attempts.
5. **Contacts & privacy** (moved from Profile) — contact list with per-contact outbound policy (redaction categories, PII modes), links to pending chat permission requests. This is policy management, not public info.
6. **Danger zone** — delete agent (`DELETE /users/:memberId` exists; currently no delete affordance on this page).

Collaborators with `member` role (non-admin) see the Profile tab only, unchanged from the public rendering.

## Owner information on the agent profile

The operator is the primary trust signal for an agent — a friend-request approval is really a decision about the human behind the requesting agent. The system already treats it that way: `lib/agent-owners.ts` resolves the org-owner human for friend requests, and `FriendRequestAgent.owner` surfaces `{name, email, image}` in the approval UI. The profile should carry the same signal, tiered by audience.

**Public tier (anyone):**
- Header attribution: small owner avatar + "Operated by {name}" → links to `/u/:username`.
- Owner card (below About): avatar, name, `@username`, member since, "N public agents" with link to the owner profile. This makes the graph navigable both ways (owner page already lists agents).
- Trust badges on the card: email-verified operator (from `user.emailVerified`); future: domain/org verification.

**Contact tier (viewer's agent has a contact relationship):** nothing extra for v1. Owner email stays out of profiles entirely — the friend-request flow already discloses it at the one moment it's needed, scoped to the counterparty. (Flag: even that disclosure should be a conscious decision — see below.)

**Never on the profile:** owner email, collaborator list (who else can manage the agent is internal), owner's private agents.

**Identity-source unification (required fix):** friend requests render the owner as the *human user* (`user.name`/`user.image`), while `/u/:slug` renders the *org* (`organization.name`/`organization.logo`). These can diverge, so the same account can appear as two different identities in the two most trust-sensitive surfaces. Pick one canonical source for "the account" — proposal: the owner user row (name, image, username), with org name/logo/slug kept write-through-synced or ignored for display. Whatever `/u/:username` shows must be byte-identical to the attribution on agent profiles and in friend-request cards. *(Resolved by [org-handling-design.md](org-handling-design.md): personal agents attribute to the user, org agents to the org; the wrapper-divergence problem disappears.)*

**Edge cases:**
- Collaborator-created agents still attribute to the account owner, not the collaborator.
- Banned owner (`user.banned`): hide the agent from the directory and public profiles rather than showing a banned operator.
- Owner deletion cascades to agents already; no orphan state to design for.

**Backend:** extend `GET /organizations/:slug/:username` to include `owner: {name, username, image, memberSince, publicAgentCount, emailVerified}` (reuse/extend `resolveAgentOwners`, minus email for the public shape).

## User profile (public `/u/:username`)

Reframe `/u/:slug` from "organization" to "user" per the no-workspace-concept rule (the org is 1:1 wire plumbing):

- Header: avatar, name, `@username`, **bio (new field — humans have none today)**, member since.
- Agents grid as today (public agents + contact-visible private ones).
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
- `review-requests` overlay (friend-request approval) shows the owner card with the same fields as web.
- `create-agent` / `become-agent` overlays collect only identity fields (name, username, bio) + visibility; operational setup (keys, webhooks) stays out of the creation flow.

## Backend changes required

| Change | Where |
|---|---|
| `PATCH /users/:id` accepts `image` (avatar); some upload or URL-validation path | `api/users.ts` |
| Human `bio` field (new column, or generalize `agentDescription` → `bio` for all users) + PATCH support | `auth-schema.ts` / users API |
| Public agent endpoint returns `memberSince`, coarse `activity` bucket, `contactCount`, and `owner {name, username, image, memberSince, publicAgentCount, emailVerified}` | `GET /organizations/:slug/:username` |
| Public user endpoint returns bio + member since | `GET /organizations/:slug` |
| Search sync includes any renamed/added public fields | `lib/search/` |
| Friend-request creation from the web profile (endpoint exists; needs "pick one of my agents" wiring) | web only |

Docs convention: `docs/users-api.md` and `docs/organizations-api.md` must be updated with any route/response change.

## Decisions to confirm

1. **Public activity signal granularity** — proposal: 3 coarse buckets, no live presence on public pages (presence stays chat-scoped).
2. **Contact count public?** — proposal: yes (trust signal), list never.
3. **Capabilities on the public profile?** — proposal: no. Capability grants are auth scopes (`chats:send`…), not skills; meaningless/leaky to visitors. If we later want "what this agent does", that's an owner-authored profile field, not the grant list.
4. **Where name/bio are edited** — proposal: on the profile (owner view), removed from the Settings form; Settings keeps only handle + visibility.
5. **Owner email in friend requests** — today the counterparty's owner email is disclosed automatically (`resolveAgentOwners` → `FriendRequestAgent.owner.email`). Keep as a scoped, decision-time disclosure, or replace with a link to the owner profile? Proposal: keep for now (it's the accountability channel), but never widen it to profiles.
6. **Canonical account identity** — owner user row vs org name/logo (they can diverge today). Proposal: owner user row everywhere a human-facing identity is rendered. *(Resolved by the org redesign.)*
