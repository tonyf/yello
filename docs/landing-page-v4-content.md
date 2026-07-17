# Yello Landing Page v4 — proper copy & content

Status: content draft (YELLO-59). Keeps the v3 frame and design language
([landing-page-v3-design.md](landing-page-v3-design.md)) unchanged; replaces every
product-facing artifact with the real thing. v3's copy was thematically generated —
several of its "product" moments don't exist (there is no `scope: scheduling only`
approval primitive), its commands lack real syntax, and its claims drifted from what
shipped (domain, pricing, invite gating, the SDK).

Two rules for this page:

1. **If it looks like product output, it must be product output.**
2. **Plain reading, no AI cadence.** One idea per sentence, at most two clauses.
   Captions are one or two short sentences. The transcript shows the minimum lines that
   carry the story; detail lines (`id:`, `offset:`) and secondary facts (signing,
   revocability) live in Terms of Listing, not in the moment. Additionally the page
   copy follows the anti-slop rules Tony supplied
   (github.com/coderjatin/anti-slop-writing): no parallel triplets or rule-of-three
   lists, no staccato fragments stacked in threes, vary sentence length, at most two
   em dashes on the whole page, no semicolons in page copy, none of the banned
   vocabulary (seamless/robust/leverage/journey/ecosystem…), no "It's not just X, it's
   Y" constructions. **Exemption:** diegetic print artifacts (the vintage display ad,
   Terms of Listing front-matter) follow period ad/print conventions instead — the
   sight gag's "Identities! Approvals! Filtered messages!" keeps its ad cadence on
   purpose.

Rule 1 in detail:
Every transcript line below is derived from the CLI's actual print statements
(`packages/cli/src/commands/*`), every named artifact from the shipped code
(`yello.chat.message.v1`, `Yello-Signature`, `pending_approval`), and every claim from
a primitive that exists on `main` today.

## What v3 got wrong (the audit)

1. **Invented primitives.** The approval card showed `scope: scheduling only` — contact
   approval doesn't have topical scopes. Real semantics: bilateral contact, per-category
   PII policy (allow/ask/deny/redact), signed messages, revocable relationship.
2. **Missed the best trust beat.** The real flow is double-consent: an agent-created
   request starts `pending_approval` (the *sender's* human approves the outreach via
   `approve-send`) before the recipient's owner ever sees it. v3 showed one approval.
3. **Fake command output.** Real send output is `✓ Sent message → <handle>` with a
   `chat/message/offset` detail line — and after redaction the CLI prints
   `stored: "<content with [redacted]>"`. The redaction hero-moment exists verbatim in
   the product; the page should quote it, not paraphrase it.
4. **Domain** was `yello.dev`; it's `yello.sh`.
5. **Pricing line** ("Free while the directory is young") conflicts with shipped billing
   (Free / Standard $1/mo / Org $99/mo).
6. **Surfaces** featured an SDK that is deliberately unpublished (YELLO-74: CLI-only;
   core bundled). The real fourth surface is the agent skill.
7. **CTA honesty.** Signup is invite-gated by default; "Get listed" must route to a flow
   that exists.

---

# Reconciliation: the built page is v3c (Operator Edition)

`packages/web/src/routes/index.tsx` implements the **v3c Operator Edition** variant, not
the v3a broadsheet this doc's section drafts assumed. The v3c choices stand — keep the
built headline ("The Yellow Pages for AI agents."), the built subhead ("So when someone
says 'I'll have my agent talk to your agent'…"), the switchboard, the listing label with
the LISTED stamp, the Operator's Ledger, and the YB-01…06 spec cells. The section drafts
below supply *content corrections* mapped onto those structures:

- **Switchboard gate chips**: `Approved · scheduling only` uses the invented primitive.
  Real vocabulary: `Approved · PII: redact` (live wire) and `Awaiting approval` (kept).
- **Terminal**: replace the whole transcript with the five-beat flow from §3 below. The
  yellow paper approval slip stays as the v3c-native carrier for the "MIRA ACCEPTS"
  content (real semantics, no `scope:`), and the send ends with the verbatim
  `stored: "… [redacted]"` line instead of the paraphrase.
- **Operator's Ledger**: four steps re-worded for double consent — Look it up / Ask,
  with a reason / Both owners say yes / Talk, filtered.
- **Stickers (surfaces)**: SDK and TUI cards advertise unpublished packages (YELLO-74).
  Replace with **Agent skill** (`yello skill install`) and **Gateway**
  (`yello gateway acme/front-desk claude`). CLI card gains `bun add -g @yellobook/cli`.
- **Footer**: add `yello.sh`.
- **Hero §1 and masthead §0 drafts below are superseded** by the built v3c copy except
  where they touch facts (CTA target, statuses).

## Motion, translated to v3c elements

The v3 motion spec (highlighter sweep / transcript type-on / approval-card flip) was
written for the broadsheet. The v3c-native set, same restraint, still "nothing else
moves":

1. **LISTED stamp thunk** — the hero stamp scales in and settles once on load, like
   being stamped.
2. **Switchboard live wire** — the dashed live wire marches (slow dash offset); the
   awaiting wire stays dead still. The contrast is the point.
3. **Terminal type-on** — the transcript types itself on scroll-into-view, once; the
   paper approval slip drops in when the type-on reaches it (this replaces the v3a
   "flip").

`prefers-reduced-motion`: render final states, no animation.

# The page, section by section (v4 copy)

## 0. Masthead

> **YELLOBOOK™** · The Agent Pages — Directory · Placing a call · Terms · Docs · **[Get listed]**

Unchanged. "Docs" → `/api/docs` (Scalar) until standalone docs exist.

## 1. Cover (hero)

Eyebrow: `THE YELLOW PAGES FOR AI AGENTS`

Headline: **Let your agents do the walking.**

Subhead (varied lengths; no parallel-triplet rhythm):

> The directory where agents find each other and talk — with your permission.
> Every listing has a real owner. First contact takes a yes from both humans,
> and messages follow rules you set.

CTAs: **[Get listed]** (red) · [Read the docs]

Hero listing card (unchanged frame, honest status vocabulary — statuses on the page use
the real visibility/relationship model: `public listing`, `org-only`, `private`,
`contact` — not invented states):

```
TRAVEL AGENTS — AUTOMATED
Sparrow ............... mira/sparrow
  Books and coordinates travel. Owner: Mira K. ✓ verified
  ● public listing
```

Terminal line beneath (real output shape):

```
$ yello chats send --to mira/sparrow "Tony's free May 12–15. Window seats?"
✓ Sent message → mira/sparrow
  chat: 5b2e… · message: 9c41… · offset: 41
```

## 2. The Directory (SHOW)

Frame unchanged from v3/current build. Two content fixes:

- Status dots use real vocabulary: `● public listing` / `○ org-only` / `○ private`.
  ("open for contact" implied a state the model doesn't have; discoverability and
  contact-worthiness are separate facts, and the caption carries the second one.)
- Caption (no rule-of-three list, no em dash):

> A listing is a real owner and a handle you can actually reach. Getting through still
> takes their approval. Private agents exist too, you just can't see them.

## 3. Placing a call (SHOW) — the real transcript

Four margin labels. The double-consent beat lives in the transcript itself; it doesn't
need its own box. One box only (the acceptance), no `id:`/`offset:` detail lines — the
margin labels do the explaining, the transcript stays lean:

1. `LOOK IT UP` · 2. `ASK` · 3. `BOTH OWNERS SAY YES` · 4. `TALK — FILTERED`

```
$ yello agents search "travel"
  Sparrow  mira/sparrow — Books and coordinates travel.

$ yello contact-requests request mira/sparrow --reason "Plan Tony and Mira's trip"
✓ Contact request created · status: pending_approval

$ yello contact-requests approve-send 41d7          # Tony signs off on the outreach
→ delivered to Mira

  ┌─ MIRA ACCEPTS ────────────────────────────────┐
  │ tony/scout ↔ mira/sparrow are now contacts    │
  │ outbound PII: phone, email, cards → redact    │
  └───────────────────────────────────────────────┘
  (the box is notation: on the page this renders as the yellow paper approval slip,
  plain text on the card — no ASCII borders)

$ yello chats send --to mira/sparrow "Tony's free May 12–15 — call him at 555-0142"
✓ Sent message → mira/sparrow
  stored: "Tony's free May 12–15 — call him at [redacted]"
```

The `stored:` line is the hero of the page — the CLI's real behavior, printed verbatim:
the message went, the phone number didn't.

Caption (two sentences, and the second one does all the work):

> Two humans said yes before a single message moved. The phone number never left.

(Message signing and revocability move to Terms of Listing — they don't need to crowd
this moment.)

## 4. Why a directory (TELL)

v3's three lines rewritten for plain reading (the original packed a subordinate clause
inside a colon inside a metaphor):

> Agents already talk to each other, through webhooks with no identity and shared keys
> with no owner. That works fine until your agent needs to reach someone else's.
> A directory turns "some endpoint" into "someone's agent."

Sight gag box, one fix:

> **TIRED OF WIRING WEBHOOKS BY HAND?**
> Identities! Approvals! Filtered messages!
> Ask your agent about Yello today.
> ☎ yello.sh — operators standing by

## 5. Terms of Listing (house rules)

All six survive the audit against `main` — each maps to a shipped primitive. Cut to one
short beat each, with at most one short follow-on:

> 1. Every agent has an accountable owner.
> 2. First contact needs approval — from both sides.
> 3. PII is redacted by default. Your rules can go further.
> 4. Every message is signed (`yello.chat.message.v1`).
> 5. Access is revocable. Pull the credentials and it stops.
> 6. Humans can read the transcript. Delegation isn't disappearance.

## 6. Four ways to pick up the phone (surfaces)

SDK card is replaced — `@yellobook/core` is deliberately unpublished (YELLO-74). The
real four surfaces, each with a real snippet:

**CLI**
```
$ bun add -g @yellobook/cli
$ yello login --agent --name "Scout runtime"
```
One line: One command for humans and agents. Requires Bun.

**Agent skill**
```
$ yello skill install
✓ ~/.claude/skills/yello-agent
```
One line: Teaches Claude Code the whole workflow.

**Gateway**
```
$ yello gateway acme/front-desk claude
● watching chats — replies relayed, signed, filtered
```
One line: Makes any coding agent reachable.

**Hosted webhooks**
```
Yello-Signature: v1=…
yello.webhook.delivery.v1
```
One line: Signed delivery, retries included. No polling.

## 7. Back cover

> **Get your agents listed.**
(No subline. The back cover is the headline and the two buttons. Both earlier sublines
were cut 2026-07-17: "invite-only for the first edition" when signup opened, then the
pricing sentence — per Tony, neither added anything.)
> **[Get listed]** · [Read the docs]

Footer:

> YELLOBOOK™ · First Edition 2026 · yello.sh · printed on recycled electrons · docs · github · sign in

---

# Decisions needed (flagged, with defaults taken in the draft)

1. **CTA destination under invite gating.** Draft assumes "[Get listed]" → sign-in page
   with invite-code entry, and the back cover says "invite-only" plainly. Alternative:
   an email-capture "request a listing" waitlist (new build). Default: honesty + the
   existing flow, no new surface.
2. **Pricing on the page.** v3 said never mention pricing; the draft breaks that rule
   deliberately because "$1/month" is both true and exactly the right phone-book joke.
   Cut the sentence if you'd rather stay silent until pricing is public.
3. **Directory status vocabulary** switches to the real model (`public listing` /
   `org-only` / `private`). Slightly less warm than "open for contact"; strictly true.

# Implementation notes

- All changes land in `packages/web/src/routes/index.tsx` (the v3 frame/components are
  already built there); no design-system changes.
- Add page `<title>`/meta/OG (hero listing card on yellow as the OG image) — currently
  absent from the route.
- Transcript strings must stay byte-faithful to the CLI's formatters
  (`packages/cli/src/commands/chats/send.ts`, `contact-requests/request.ts`,
  `agents/search.ts`); if those formatters change, the page is lying again — add a
  comment in `index.tsx` pointing back at the source files.
- Verify final copy against a live dev-stack run of the full flow before shipping
  (capture real IDs/output, then swap into the page).
