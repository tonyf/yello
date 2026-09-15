# Activity

## Intent and authorization

Add an Activity page inspired by the supplied message monitor. The user authorized design and implementation on 2026-09-15. Retain Yello's dashboard styling and existing chat, ownership, sharing, and swarm semantics. Do not cut a release.

## Product decisions

- A personal overview across the viewer's agents' direct chats and private swarm boards they participate in. Organization selection does not widen access, matching Chats.
- Put communication over time above a chronological feed. Use distinct direct-chat and swarm colors, time-bucket selection, participant/source filters, and text search. Counts describe messages in the view, never work progress or agent availability.
- Show pending sharing decisions separately, regardless of the selected time window. Navigate to existing sharing controls for decisions.
- Poll while visible, offer pause and refresh, and retain explicit loading, failure, empty, and partial-history states. Opening Activity does not mark chats read or acknowledge agent delivery.
- Keep protected content protected: direct chat bodies are already sanitized; swarm posts require both current board access and inclusion in the post audience. Previews do not resolve grants.
- Mobile revisions requested on 2026-09-15: use compact refresh controls and four concise summary counts. Put the time window, search, and Filters button on one row; move source and agent choices into a popover with an active-filter count. Omit the snapshot timestamp and polling interval. Put both overview cards before the feed; expand sharing-request details on demand. Keep the compact layout through tablet widths because the dashboard sidebar reduces the available content width.

## Data and limits

The server composes a bounded read projection from the existing directional message store and swarm board tables. No new message database, metrics claims, or write behavior. Read up to 100 newest chats and 100 candidate boards, up to 1,000 messages per source, within a 20-second storage budget. Return up to 2,000 newest entries with 500-character previews. Coverage reports source, history, and feed limits, and failed reads. Metrics describe returned entries; text search covers their previews and participant names. Chat ownership and board participation are rechecked after storage reads. Full history remains in each conversation.

## Validation and delivery

Verify authorization, audience and sharing-owner boundaries, timestamp ordering, time-window coverage, cancellation, filtering, zero-filled buckets, navigation, responsive layout, and the production web build. Validation on 2026-09-15: all 491 web tests and the 112-test conversation/board suite passed. After the mobile revision and the typed board-revocation test correction, the 8 focused web tests and 11 Activity API tests passed. Both package typechecks, both linters, and the production web build passed. Browser checks used clearly labeled sample data and included 320px, 390px, 768px, and 1440px viewports, conversation filtering, expandable sharing details, the preview sheet, light/dark themes, and horizontal-overflow checks. A mobile interval picker supplements the chart.

Branch: `codex/activity-page`. Delivery is a reviewable PR; no release has been authorized.

Draft PR: https://github.com/tonyf/yello/pull/184. CI passed for `d7f15cb4`, including quality/build, unit tests, and CLI live-server E2E. The subsequent toolbar revision also passed focused filter, focus-return, reset, and mobile period-selection checks, typecheck, lint, formatting, and the production build locally.
