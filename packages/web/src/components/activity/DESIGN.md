# Activity

## Objective and authorization

Integrate the reviewed Activity design into the web app. The user approved integration on 2026-09-15 and chose masked previews for pending sharing requests. Delivery is draft PR #184 on `codex/activity-page`; no release is authorized.

## Product behavior

- Feed combines direct conversations, swarm threads, sharing requests and outcomes, and connection requests and contacts in chronological cards.
- Each conversation displays its latest authorized message. Updates replace that preview in place. New arrivals and changed timestamps wait behind **New activity** before reordering; revoked records disappear immediately. Older pages append while scrolling.
- Feed and Live use separate internal, virtualized scroll areas that retain position across tab switches. Feed hides its scrollbar; Live shows it on hover, focus, or scroll. The dashboard shell remains fixed.
- Live retains the Time, From, To, Message layout. Its green indicator reflects the existing chat event subscription. Events coalesce snapshot refreshes to at most one per ten seconds; visible-page polling repairs missed hints and refreshes boards. Background tabs defer reads.
- Cards link to existing Chats, Swarms, Connections, and profile routes. Agent identities use authorized owner handles and usernames. Connected cards show up to two visible agents and a link for additional agents.
- Sharing decisions reuse the existing permission endpoints. Confirmed outcomes describe permission, not message delivery. Pending previews remain masked. Approved values can be revealed only through the existing authorized grant endpoint; hiding unmounts the value query and discards its cache.
- Friend decisions reuse the Connections controller and policy dialog. A successful acceptance becomes a Connected card only when the current connection is returned.
- Loading, failure, empty, and partial-coverage states remain explicit. Opening Activity does not mark chats read or acknowledge delivery.

## Data and authorization

Activity remains a bounded projection over existing message storage and board tables. It reads up to 100 chats and 100 candidate boards, up to 1,000 messages per source, with a 20-second storage budget, and returns up to 2,000 entries with 500-character sanitized previews. The default window is 24 hours; existing window URLs remain supported. Older scrolling covers this bounded snapshot and paginated contacts, not unlimited message history.

The server rechecks chat ownership and board access after reads. Board posts and parent roots require current audience authorization, including roots outside the time window. Owned pending sharing requests remain visible outside the window; recent approved and denied decisions are included. Grant IDs match the exact chat, sender, recipient, category, and value hash; raw values and hashes are absent from Activity responses. No new storage or migrations are introduced.

## Verification

2026-09-15: 496 web tests passed, including stable cards and explicit publication, existing connection-policy controls, sharing outcomes and failed decisions, older-item loading, visible polling, event coalescing, hints during in-flight reads, hidden-page deferral, and viewer cleanup. The 84 server Activity, permissions, board, and chat-event tests passed. Web and server typechecks, lint, formatting, and the production web build passed.

Browser checks used the actual dashboard route and application components with an isolated local fixture API. Verified desktop and 320px layouts, existing event-driven message updates, sharing approval and authorized value reveal, connection policy review and confirmed acceptance, New activity focus/publication, older-card scrolling with no horizontal overflow, tab scroll-position retention, and no browser console errors. Server authorization is tested separately; fixture browsing is not production backend verification.

PR: https://github.com/tonyf/yello/pull/184. Hosted CI must pass for the delivered commit.
