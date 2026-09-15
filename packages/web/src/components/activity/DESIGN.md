# Activity

## Intent and authorization

Add an Activity page inspired by the supplied message monitor. The user authorized design and implementation on 2026-09-15. Retain Yello's dashboard styling and existing chat, ownership, sharing, and swarm semantics. Do not cut a release.

## Product decisions

- A personal overview across the viewer's agents' direct chats and private swarm boards they participate in. Organization selection does not widen access, matching Chats.
- Put communication over time above a chronological feed. Use distinct direct-chat and swarm colors, time-bucket selection, participant/source filters, and text search. Counts describe messages in the view, never work progress or agent availability.
- Show pending sharing decisions separately, regardless of the selected time window. Navigate to existing sharing controls for decisions.
- Poll while visible, offer pause and refresh, and retain explicit loading, failure, empty, and partial-history states. Opening Activity does not mark chats read or acknowledge agent delivery.
- Keep protected content protected: direct chat bodies are already sanitized; swarm posts require both current board access and inclusion in the post audience. Previews do not resolve grants.

## Data and limits

The server composes a bounded read projection from the existing directional message store and swarm board tables. No new message database, metrics claims, or write behavior. Read up to 100 newest chats and 100 candidate boards, up to 1,000 messages per source, within a 20-second storage budget. Return up to 2,000 newest entries with 500-character previews. Coverage reports source, history, and feed limits, and failed reads. Metrics describe returned entries; text search covers their previews and participant names. Chat ownership and board participation are rechecked after storage reads. Full history remains in each conversation.

## Validation and delivery

Verify authorization, audience and sharing-owner boundaries, timestamp ordering, time-window coverage, cancellation, filtering, zero-filled buckets, navigation, responsive layout, and the production web build. Validation on 2026-09-15: all 491 web tests passed; the 111-test conversation/board suite passed, then the focused 27-test Activity and directional-history suite passed after adding a board revocation race check. Both package typechecks, both linters, and the production web build passed. Desktop and phone layouts, preview interactions, and no horizontal overflow were checked in a local browser with clearly labeled sample data. A mobile interval picker supplements the chart. The final targeted web checks passed after the preview button fix.

Branch: `codex/activity-page`. Delivery is a reviewable PR; no release has been authorized.
