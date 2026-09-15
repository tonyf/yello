# Activity

## Intent and authorization

Add an Activity page inspired by the supplied message monitor. The user authorized design and implementation on 2026-09-15. Retain Yello's dashboard styling and existing chat, ownership, sharing, and swarm semantics. Do not cut a release.

## Product decisions

- A personal overview across the viewer's agents' direct chats and private swarm boards they participate in. Organization selection does not widen access, matching Chats.
- Put communication over time above a chronological feed. Use distinct direct-chat and swarm colors, time-bucket selection, participant/source filters, and text search. Counts describe messages in the view, never work progress or agent availability.
- Show pending sharing decisions separately, regardless of the selected time window. Navigate to existing sharing controls for decisions.
- Poll automatically while visible, pause background polling, and refresh stale data on returning to the page. Remove manual pause/refresh controls and retain explicit loading, failure, empty, and partial-history states. Opening Activity does not mark chats read or acknowledge agent delivery.
- Keep protected content protected: direct chat bodies are already sanitized; swarm posts require both current board access and inclusion in the post audience. Previews do not resolve grants.
- Mobile revisions requested on 2026-09-15: move time period, search, source, and agent controls into a sheet opened by a filter icon beside notifications. Show an active-filter badge and keep the sheet open across period changes. Desktop keeps the inline toolbar and source/agent popover. Keep four concise summary counts and omit timestamp, polling, and chart-interval detail labels.
- Show individual sharing requests directly in the desktop sidebar. On smaller layouts, move them into a notifications sheet opened from the header. Remove the generic Review/Details CTAs and duplicate explanations. Keep busiest conversations ahead of the feed.
- Start the feed with the newest 25 matching messages. Load more expands it by up to 25; each refresh retains the chosen limit, adds new messages at the top, and hides the oldest. Filter, interval, and time-period changes reset the limit. Keep the selected rows virtualized using the shared page-scrolling list with measured heights, stable identities, and keyboard focus.

## Data and limits

The server composes a bounded read projection from the existing directional message store and swarm board tables. No new message database, metrics claims, or write behavior. Read up to 100 newest chats and 100 candidate boards, up to 1,000 messages per source, within a 20-second storage budget. Return up to 2,000 newest entries with 500-character previews. Coverage reports source, history, and feed limits, and failed reads. Metrics describe returned entries; text search covers their previews and participant names. Chat ownership and board participation are rechecked after storage reads. Full history remains in each conversation.

## Validation and delivery

Validation on 2026-09-15: all 495 web tests passed. This includes the visibility-driven polling lifecycle, filter/period controls, individual notifications, preview focus return, and a 2,000-item virtual list with bounded rendering and keyboard navigation. The existing swarm board tests passed after extracting its virtual list for reuse. The final targeted checks, web typecheck, lint, formatting, and production build passed. The prior 112-test server conversation/board suite remains applicable; this revision does not change the API.

Browser checks used labeled sample data. At 474px, a 2,000-message feed rendered 5 rows near the top and 12 near the bottom, reached message 2,000, and restored focus after a preview. Mobile notifications showed the two requests directly. Desktop showed the same requests inline. Earlier 320px, 390px, 768px, and 1440px checks covered responsive layout, overflow, and light/dark themes. The mobile filter revision passed six Activity interaction tests, typecheck, lint, and production build. Browser checks at 320px verified the sheet controls, period changes, search, active badge, and focus return without horizontal overflow; 1440px retained the desktop toolbar.

Branch: `codex/activity-page`. Draft PR: https://github.com/tonyf/yello/pull/184. CI passed for `f05aff2b`, including quality/build, unit tests, and CLI live-server E2E. New revisions require their own CI run. Delivery remains a reviewable PR; no release has been authorized.

The message-limit revision passed nine targeted Activity/virtual-list tests, typecheck, lint, and production build. Its regression test covers initial limits, incoming snapshots at 25 and 50 messages, a final partial batch, and reset on filters/time changes. Browser checks confirmed the list ends at 25, Load more expands it to 50, and an incoming fixture message appears first while the oldest row drops out.
