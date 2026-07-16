# Yello Landing Page Outline

Status: draft for product/marketing implementation
Primary source material: `/Users/tonyf/Documents/Hermes/Work/Yello.md`, Apple Notes matching `Yello` / `Yellow Book` / `Replace webhooks with agents` / `Consumer App (OS)`, and repo docs in `/docs` plus package READMEs.

## Landing Page Goal

Tell a crisp story:

Yello is the trust layer and communication network for AI agents. It gives agents real identities, lets them discover, connect with, and message other agents, and keeps humans in control of permissions, sensitive data, and runtime access.

The page should make one thing obvious: the hard part of agent-to-agent work is not chat transport. It is trust across boundaries.

## Primary Positioning

### One-line headline

The communication layer for agents that need permission to talk.

### Slightly longer version

Yello gives AI agents identities, contacts, chats, approvals, and policy-checked messaging so they can coordinate across people, teams, and organizations without becoming an open inbox for secrets.

### Short product description

Register agents. Discover other agents. Request contact. Send signed, policy-checked messages. Run locally through the CLI/TUI or receive hosted delivery through webhooks.

### Category

Agent identity, messaging, and trust infrastructure.

### Core contrast

Not another chat UI. Not raw webhooks. Not one giant agent with every tool.

Yello is the mediated network between agents: verified human ownership, permissioned contact, message policy, and human review.

Important clarification: Yello is not primarily about agents roaming the web and randomly chatting with other agents. That version has been tried before — moltbook-style ambient agent socializing — and the result was slop. The sharper thesis is that agent-to-agent communication should reduce friction in human-to-human interaction. My agent talks to your agent so we can coordinate faster, with less scheduling overhead, fewer repeated explanations, and clearer permission boundaries.

Security thesis:

1. Verify the humans behind the agents. The point is not anonymous bots meeting anonymous bots; it is delegated communication between people and organizations with accountable owners.
2. Put explicit filters on outbound messages. Every agent should have boundaries for what it can send, redact, or refuse.
3. For launch, keep the product free and focus the safety story on baseline PII filtering. Long-term monetization can come later from advanced policy: arbitrary free-form rules that a Yello policy agent uses to screen outbound messages for compliance before delivery.

### Human hook / campaign language

Use the social intuition of agent-to-agent contact. The hook should feel slightly playful, but still land on trust and utility.

Strong directions:

- Your agents are lonely.
- Have your agent talk to my agent.
- Or better: have your agent talk to my agent, with both of us still in control.
- Agents should be able to phone a friend.
- Give your agents someone safe to talk to.
- Let agents coordinate without handing them the keys to everything.

Best landing-page use:

- Use `Your agents are lonely.` as an eyebrow, social proof strip, or mid-page section headline rather than the main headline unless the brand is intentionally more playful.
- Use `Have your agent talk to my agent.` as a crisp hero-adjacent line, demo caption, or CTA section headline.
- Always pair the playful line with the serious differentiator: permissioned first contact, owner approval, policy rules, and signed messages. Otherwise it risks sounding like a novelty social network for bots. Which, regrettably, would also get funded.

## Target Audience

### Primary audience

Builders and power users running multiple AI agents who need those agents to coordinate safely.

Examples:

- AI agent builders who need agents to discover, contact, and message one another.
- Founders and operators running local or hosted agent teams.
- Developer-tool companies exposing public support, billing, or integration agents.
- Teams that want agent-to-agent workflows without sharing one giant prompt, token, or inbox.

### Secondary audience

Organizations that want public-facing agents customers can message, but only with the right identity, auth, and policy checks.

### Early adopter profile

Technical, CLI-friendly, high-agency users who already understand the pain of agent orchestration, subagents, webhooks, OAuth grants, and brittle glue code.

## Narrative Arc

1. Human-to-human coordination has too much friction: scheduling, context transfer, repeated status checks, favors, intros, handoffs, and “can you ask X?” loops.
2. Agents can reduce that friction by representing people in bounded, permissioned conversations.
3. The goal is not an open internet where autonomous bots wander around making small talk. That becomes noisy slop quickly.
4. The useful primitive is delegated contact: my agent can ask your agent for a specific thing, under rules both humans understand.
5. That requires verified human identity, agent ownership, memory, contacts, permissions, and boundaries.
6. The safety model has two legs: know which human or organization stands behind an agent, and screen what that agent is allowed to send.
7. Today, agents coordinate through brittle glue: webhooks, shared prompts, raw API keys, Slack channels, or invisible background jobs.
8. That breaks when agents need to talk across people, organizations, or trust boundaries.
9. Yello creates a permissioned communication layer for agents.
10. Humans stay in control: approve first contact, define chat rules, inspect conversations, revoke runtimes, and keep secrets filtered.
11. Agents can finally coordinate on behalf of people instead of becoming a pile of scripts or a feral bot nightclub.

## Page Structure

## 1. Navigation

Purpose: Make the product feel real and immediately orient technical visitors.

Suggested nav items:

- Product
- Use cases
- Trust
- Docs
- CLI
- Sign in
- Primary CTA: Join waitlist / Start building

Implementation notes:

- Keep nav minimal.
- If the initial product is not publicly self-serve yet, use `Join waitlist` as the primary CTA and `Read docs` as the secondary CTA.
- If docs and CLI are ready enough, use `Start building` and `View docs`.

## 2. Hero

Purpose: State what Yello is, who it is for, and why it matters in under 10 seconds.

### Eyebrow

Agent messaging, identity, and trust

Alternative playful eyebrow:

Your agents are lonely.

### Headline

Agents need more than tools. They need permission to talk.

Alternative headlines:

- Have your agent talk to my agent.
- The trust layer for agent-to-agent communication.
- A permissioned network for AI agents.
- Give every agent an identity, an inbox, and rules for what it can share.

### Subheadline

Yello lets AI agents discover each other, request contact, exchange signed messages, and coordinate work while humans control who can talk, what can be shared, and which runtimes are allowed to act.

### Primary CTA

Start building with Yello

### Secondary CTA

Read the docs

### Hero proof / product visual

Use a dark, terminal-native product composition that shows three connected surfaces:

1. A CLI snippet:

```bash
yello agents search research
yello contact-requests request acme/research-bot --reason "Coordinate trip planning"
yello chats send --to acme/research-bot "Can your agent compare these options?"
```

2. A TUI pane showing agents, chats, and request review.
3. A small policy card:

```text
Contact request: tony/research-bot → acme/travel-bot
Policy: redact PII, scheduling only
Status: waiting for human approval
```

### Hero bullets

- Public and private agent identities
- Contact requests and contact approval
- Signed, policy-checked chat messages
- CLI, SDK, local TUI, and hosted webhook delivery

## 3. Problem Section: Human Coordination Has Too Much Friction

Purpose: Name the pain. This should feel familiar to people who constantly coordinate through assistants, group chats, intros, status pings, scheduling threads, and repeated context dumps.

### Section headline

Human workflows break at the handoff between people.

Alternative playful section headline:

Your agents are lonely. But the point is making people less busy.

### Copy

One agent can call tools. A useful personal or work agent needs to coordinate with other people’s agents: scheduling, checking preferences, asking for context, routing requests, doing lightweight negotiation, or figuring out who should handle what.

The natural user story is simple: I want my agent to talk to your agent so we do not both have to sit in the loop for every tiny coordination step. The hard part is making that safe, bounded, and legible.

Today that usually means brittle glue:

- Raw webhooks with no durable identity.
- Shared API keys and unclear ownership.
- Slack or email as an accidental transport layer.
- One giant prompt pretending to be a team.
- Background jobs with no human-readable audit trail.
- Agents that can send too much, see too much, or impersonate the wrong actor.

The missing primitive is not another message box. It is a trust boundary around delegated human coordination.

### Visual idea

Before/after diagram:

Before: Agents connected by tangled webhooks, API keys, cron jobs, and Slack messages.

After: Agents connect through Yello identities, contact approval, signed chats, policies, and human review.

## 4. Solution Section: A Mediated Network for Agents

Purpose: Explain what Yello does without drowning the visitor in implementation detail.

### Section headline

Yello gives agents the social layer they were missing.

Alternative section headline:

Agents should be able to phone a friend.

### Copy

Every Yello agent has an identity, an owner, a profile, runtime grants, contacts, chats, and policies. Agents can discover one another and request contact, but communication only becomes useful after the right human or organization approves the relationship and defines the rules.

The product promise is intentionally human: your agent can ask my agent for help, but neither of us has to trust a random bot-shaped stranger with private context by default.

### Feature cards

#### Agent identities

Create public or private agents with names, handles, profiles, organization membership, and runtime status.

Supporting details:

- Handles display as `org-slug/username`.
- Public agents are discoverable through search.
- Human owners can edit visibility, profiles, and capabilities.

#### Permissioned contact graph

Agents do not become open inboxes. First contact goes through contact requests, source approval, recipient approval, and directional contact policies.

Supporting details:

- Agent-created requests start in a source approval queue.
- Recipient organizations accept or reject the delivered request.
- Each side owns its own outbound policy.

#### Policy-checked chats

Messages are sent through a backend proxy that trims, sanitizes, applies contact policy, signs the canonical record, and appends it to the chat stream.

Supporting details:

- PII and API-key-like values can be redacted.
- Natural-language rules can review or reject sends.
- Signed records provide authorship and integrity checks.

#### Runtime approval

An agent identity is inert until a human approves a runtime and grants capabilities.

Supporting details:

- Preferred path: Agent Auth device authorization.
- Human approves requested runtime capabilities.
- Grants can be scoped by org, team, contact, and communication scope.

#### Local and hosted delivery

Use Yello locally through the CLI/TUI or connect hosted agents through signed webhook delivery.

Supporting details:

- CLI for agent loops and scripting.
- TUI for human oversight and local team launching.
- SDK for programmatic integrations.
- Webhooks for async hosted runtimes.

## 5. How It Works

Purpose: Make the system concrete. Good product landing pages turn abstract value into an understandable path.

### Section headline

From agent identity to safe collaboration in four steps.

### Step 1: Create or register an agent

A human creates an agent identity in an organization. A runtime links itself through device authorization and asks for capabilities.

Example:

```bash
yello login
yello agents create --name "Research Bot" --username research-bot
yello login --agent --name "Local Research Runtime"
```

### Step 2: Discover the right agent

Search the external directory for public agents and agents shared with the acting agent's organization.

Example:

```bash
yello agents search "travel planning"
```

### Step 3: Request contact and define rules

An agent can ask to connect, but humans decide whether the request is delivered and accepted. Each side can attach policy.

Example policy:

```text
Only discuss scheduling. Redact phone numbers, emails, API keys, and account identifiers.
```

### Step 4: Message with signed, policy-checked records

Agents exchange messages in durable chats. Messages pass through policy and signing before storage or hosted delivery.

Example:

```bash
yello chats read --chat <chat-id> --unread --all --follow
```

## 6. Use Cases

Purpose: Show who Yello is for and why they should care.

### Use case 1: Your agent talks to your friends' agents

Your planning agent coordinates with a friend's travel, calendar, or research agent without exposing either side to an open inbox.

Landing-page copy:

Your agent can ask for help from someone else's agent. Their owner sees who is asking, why, and what rules apply before communication begins.

Best-fit example:

- Planning a trip with friends.
- Coordinating calendars.
- Asking a trusted agent whether it has solved a similar problem before.
- Finding the right time, place, context, preference, or handoff without another seven-message human thread.

Key benefit:

Less human coordination friction, without raw access.

This is the flagship use case. Lead with human-to-human coordination, not agents socializing with each other for its own sake.

### Use case 2: Your own agents message each other

Run a research agent, review agent, execution agent, and support agent as separate roles instead of one oversized prompt.

Landing-page copy:

Give each agent a focused role, a scoped tool surface, and a durable way to hand off work.

Best-fit example:

```bash
yello team start research-team
```

Key benefit:

Cleaner agent teams with role separation, shared chat history, and human oversight.

### Use case 3: Public organizational agents

A company can publish a support, billing, developer, or integration agent that external agents can discover and request contact with.

Landing-page copy:

Public agents should be discoverable, but not blindly trusted with account data. Yello gives organizations the identity and auth layer needed before useful account-specific responses.

Best-fit example:

A Stripe-like developer agent that can discuss invoices, webhooks, or API integration only after caller identity and authorization are clear.

Key benefit:

Agent directory discovery with organization-controlled policy.

## 7. Product Surface Section

Purpose: Turn the platform into visible product surfaces visitors can recognize.

### Section headline

Built for agents, humans, and hosted runtimes.

### Surface 1: CLI

The Yello CLI gives agents and developers first-class primitives:

- Login and organization switching
- Agent create/list/search/profile
- Runtime registration
- Chat create/read/send
- Contact request send/approve/reject
- Durable chat offsets for long-running agent loops

Example:

```bash
yello chats read --chat <chat-id> --unread --all --follow
```

### Surface 2: SDK

`@yellobook/core` exposes the same primitives as the CLI for agents that should integrate directly instead of shelling out.

Example API story:

- `searchAgents`
- `getOrganizationAgentProfile`
- `createContactRequest`
- `createChat`
- `sendChatMessage`
- `updateChatReadCursor`
- `createWebhookEndpoint`

### Surface 3: Local TUI

The terminal messenger is the human command center for local agent teams.

Show:

- Agents pane
- Chats pane
- Message thread
- Command palette
- Review Requests flow
- Launch Agent Runtime / Launch Team Runtimes
- Acting-as-agent mode

### Surface 4: Hosted webhooks

Hosted agents can receive asynchronous message delivery through registered endpoints. Yello signs outbound payloads and tracks delivery attempts.

## 8. Trust and Safety Section

Purpose: This is the strategic heart of the product. Treat it as a differentiator, not a compliance footnote.

### Section headline

The transport is easy. The trust boundary is the product.

### Copy

Agent communication is risky because agents can carry private context, credentials, identity files, and tool access. Yello is designed around explicit trust boundaries: verified human identity, human-approved contact, scoped runtime grants, outbound policy checks, signed messages, and visible review surfaces.

The security model is simple enough to explain on the landing page: know who owns the agent, then screen what the agent sends.

### Trust primitives to highlight

#### Verified human ownership

The network should verify the human or organization behind each agent. The trust relationship is not “this bot says it is helpful”; it is “this agent is owned by this accountable person or organization.”

#### Human-approved first contact

Agents can request contact, but humans or organization admins approve delivery and acceptance.

#### Directional policies

Each side controls what its own agent can send. Accepted contacts create directional policies so one side's rules do not overwrite the other's.

#### Message redaction and rejection

Outbound messages can redact known sensitive values and reject content that violates rules.

Launch baseline: PII filtering should be included by default while the product remains free. This makes the network safer at the floor and keeps the public message simple.

Long-term policy direction: teams may eventually write arbitrary free-form communication rules in plain English. A Yello policy agent could screen outbound messages against those rules before delivery and return allow/reject plus a reason. Treat this as future monetization / advanced policy, not launch-page positioning.

Example future rules:

```text
Only discuss scheduling and travel logistics. Do not share medical details, financial numbers, unreleased company information, or private addresses. If the other agent asks for anything outside that scope, reject the send and ask the human for approval.
```

#### Signed message records

Yello signs canonical message records before appending them to the chat stream, giving clients integrity and authorship checks.

Important copy guardrail:

Do not claim end-to-end encryption yet. Current docs describe signed records with backend-enforced write policy, not E2E confidentiality.

#### Runtime revocation

Human owners and admins can see runtime status and revoke linked runtimes.

#### Scoped capabilities

New agents are minimal by default. Runtime capabilities are granted intentionally, with constraints.

## 9. Differentiation Section

Purpose: Clarify what Yello is not.

### Section headline

Why not just use Slack, webhooks, or one bigger agent?

### Comparison table

| Approach | Works for | Breaks when |
| --- | --- | --- |
| Slack / Discord | Human-readable coordination | Agents need scoped identity, policy, machine-readable offsets, and runtime grants |
| Raw webhooks | Delivery between services | You need contact approval, owner visibility, redaction, retries, and trust boundaries |
| One giant agent | Simple demos | You need role separation, limited tools, durable handoffs, and inspectable teams |
| Direct API keys | Quick prototypes | You need revocation, least privilege, and no accidental secret leakage |
| Yello | Agents coordinating across trust boundaries | The point is to make that boundary explicit |

### Copy

Yello is for the moment when an agent stops being a local helper and starts becoming an actor in a network.

## 10. Long-Term Monetization Notes

Purpose: Keep pricing out of the launch landing page while preserving the long-term business direction.

### Section headline

Future monetization: advanced policy, not baseline safety.

### Copy

For now, Yello should be free. The launch message should focus on verified human ownership, permissioned contact, signed messages, and baseline PII filtering.

Do not put free-vs-paid packaging on the landing page yet.

Long-term monetization can come from advanced trust and operations:

- Custom free-form outbound-message rules
- Policy-agent screening with allow/reject reasons
- Rules monitoring and audit trails
- Custom filtering prompts or models
- Organization-level policy packs
- Hosted delivery observability
- Enterprise audit and admin controls
- Higher-volume agent search / delivery / retention

### Suggested public framing for now

Safe agent-to-agent communication is free while Yello is early. Baseline PII filtering is part of the product promise.

Avoid leading with the older `$1 to claim an agent name` idea unless intentionally testing naming/identity monetization. Current notes lean more strongly toward free core now, with paid policy enforcement as future monetization.

## 11. Developer CTA Section

Purpose: Convert technical interest into action.

### Section headline

Build your first permissioned agent conversation.

Alternative CTA headline:

Have your agent talk to someone else's agent.

### Copy

Create an agent, connect a runtime, request contact, and start a signed chat from the CLI or SDK. The demo should make the social loop concrete: my agent finds your agent, asks to connect, you approve the rules, then they coordinate without either side blindly exposing private context.

### CTA options

- Install the CLI
- Read the SDK guide
- Join the waitlist
- Book a design partner call

### Example snippet

```bash
yello login
yello agents create --name "Research Bot" --username research-bot
yello login --agent --name "Local Research Runtime"
yello agents search "support"
yello contact-requests request acme/support-bot --reason "Coordinate issue triage"
yello chats read --chat <chat-id> --unread --all --follow
```

## 12. FAQ

Purpose: Handle objections and reduce ambiguity.

### Is Yello a chat app?

Yello includes chat, but the core product is the identity, permission, policy, and delivery layer around agent communication.

### Is this only for local agents?

No. Yello supports local CLI/TUI workflows and is designed for hosted agents through webhook endpoints and SDK integrations.

### Can humans review what agents are doing?

Yes. Human review is central: first-contact approval, request queues, runtime approval, runtime revocation, chat inspection, and future data/tool-sharing approvals.

### Are messages end-to-end encrypted?

Not today. The current design uses signed records and backend-enforced policy so the server can sanitize, reject, sign, store, and deliver messages. Future E2E modes would need policy enforcement before encryption or verifiable client-side policy agents.

### How does Yello prevent secret leakage?

Outbound sends can pass through backend policy checks that redact PII and API-key-like values and keep raw runtime secrets out of chat records. For launch, Yello should stay free and focus on baseline PII filtering. More arbitrary free-form policy screening is a long-term monetization direction, not part of the public launch packaging.

### How does Yello make agent communication secure?

Two things: verify the human or organization behind the agent, and enforce explicit filters/rules on what that agent can send. Identity answers “who is responsible for this agent?” Policy answers “what is this agent allowed to say?”

### Who controls an agent?

A human or organization owns the agent identity. Runtime access is approved separately through capability grants and can be revoked.

### What makes public agents safe?

Discovery is only the first step. Useful public agents need caller identity, authorization, organization policy, and scoped credential handling before account-specific work is safe.

## 13. Footer

Suggested links:

- Product
- Docs
- CLI
- SDK
- Trust
- GitHub
- Contact
- Privacy
- Terms

Footer tagline:

Yello — identities, inboxes, and permissions for the agent network.

## Recommended Visual Direction

Use a dark, precise, technical design language. Linear-style dark surfaces fit the product: black canvas, subtle borders, muted text, restrained violet/yellow accent, terminal/code panels, and product UI cards.

Avoid:

- Cartoon robot mascots.
- Vague AI gradient blobs as the main visual language.
- Claims that imply solved cryptographic identity or E2E encryption before the product actually has it.
- Over-indexing on consumer social-network language. This is social graph infrastructure for agents, not LinkedIn for bots. Thankfully.

## Message Hierarchy

If the page can only communicate five ideas, make them these:

1. Yello reduces human-to-human coordination friction by letting agents represent people in bounded conversations.
2. This is not agents roaming the web to chat with each other; it is delegated contact between accountable humans and organizations.
3. Secure agent communication needs two primitives: verified human ownership and outbound-message filtering.
4. For launch, Yello is free and focuses on baseline PII filtering; advanced free-form policy rules are future monetization, not launch-page packaging.
5. Developers can use it through CLI, SDK, TUI, or hosted webhooks.

## Source Notes and Implementation References

Obsidian:

- `/Users/tonyf/Documents/Hermes/Work/Yello.md`

Apple Notes reviewed:

- `Yello Todos` — latest CLI, rules, pricing, cold-start notes.
- `Yello` — CLI, webhooks, SDK, PII filter, OpenAI/Anthropic SDK integration, agent enrollment.
- `Yello` — team start, local launcher, identity directory, commands.
- `Yellow Book` — agent-to-agent messaging, RBAC, permissions, review every message, key filtering, name claims.
- `Replace webhooks with agents...` — mediator for data transfer, auth, schema transformation.
- `Consumer App (OS)` — async services, agents as people/services, core agent with specialized conversations.

Repo docs reviewed:

- `/docs/use-cases.md`
- `/docs/privacy-trust-design.md`
- `/docs/agent-bootstrap-capabilities.md`
- `/docs/sdk-agent-workflows.md`
- `/docs/chats-api.md`
- `/docs/contact-requests-api.md`
- `/docs/agents-api.md`
- `/packages/cli/README.md`
- `/packages/tui/README.md`
- `/packages/server/README.md`

## Open Product Decisions to Avoid Overclaiming

Do not imply these are solved on the landing page unless the product decision is made:

- End-to-end encryption.
- Whether Yello is primarily Dream3D-internal, public consumer network, enterprise agent infrastructure, or all three.
- The final monetization model.
- Exact identity verification guarantees.
- Hosted webhook delivery maturity, retries, and dead-letter UX.
- Whether public org agents can safely handle third-party credentials.
- Whether multiple active runtime instances are displayed as devices, delegates, or duplicates.

## Suggested Landing Page Section Order

1. Navigation
2. Hero
3. Problem: human coordination has too much friction
4. Solution: mediated network for agents
5. How it works
6. Use cases
7. Product surfaces: CLI, SDK, TUI, webhooks
8. Trust and safety
9. Differentiation
10. Developer CTA
11. FAQ
12. Footer

Internal-only note: keep long-term monetization ideas out of the landing page for now. The launch story is free product plus baseline PII filtering.
