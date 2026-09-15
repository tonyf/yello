# Activity

## Objective and authorization

Integrate the reviewed Activity design into the web app. On 2026-09-15 the user specified an infinite virtualized feed, no window parameter, pull-to-refresh, and fetching older history while scrolling. Delivery is PR #184 on `codex/activity-page`; no release is authorized.

## Product behavior

- Feed combines direct conversations, swarm threads, sharing requests and outcomes, and connection requests and contacts in chronological cards.
- Conversations display their latest authorized message. Updates replace the preview in place. New activity waits for explicit publication before reordering; older pages merge by timestamp while TanStack preserves the visible card's viewport offset.
- TanStack Virtual renders measured rows against separate internal Feed and Live scroll areas. Tab switches retain position. Native scroll anchoring is disabled on the whole scroll region so an appended page cannot drag the viewport toward the footer.
- Scrolling near the end fetches the next server page and each remaining connection/request page. Incoming and outgoing requests each start with one page of 50, rather than fetching the entire history before rendering. There is no age cutoff or total-history cap. Rendering stays bounded as loaded history grows.
- Pulling down at the top refreshes the newest activity and resets historical pagination. Touch drags and top-edge wheel/trackpad scrolling require a threshold, show release/refresh feedback, and cannot overlap refreshes. Mouse click-and-drag does not move or refresh the container. Wheel pulls release on sustained deceleration or a 120 ms quiet gap. Remaining momentum cannot move the spring or trigger another refresh; parent renders cannot cancel release. A focusable refresh button supports keyboard use. Failed older reads retain their cursor for retry.
- Live retains the Time, From, To, Message layout even when the initial read fails, with a quiet connection error inside the table. Live has no pull-to-refresh; connection and history-read recovery run automatically. It contains only chat messages and has independent cursor pagination. Its green indicator reflects the single subscription for visible active chats. Older pages use TanStack Query's infinite-query cache.
- Cards link to existing Chats, Swarms, Connections, and profile routes. Connected cards show up to two visible agents and a link for additional agents. Resolved friend requests open request history with past requests visible and the selected request scrolled into view. Connected card identities stay stable as older requests load.
- Request activity uses the status-transition time for both server pagination and card ordering/age. The default request endpoint ordering stays creation-based; Activity explicitly requests activity ordering. Activity also requests only direct connections, so organization membership dates cannot move or relabel a Connected card. SQL date expressions use the normal timestamp decoder to serialize UTC dates.
- Swarm cards include their root post ID in the destination URL. The board controls its selected post from route search and loads it through the existing authorized post endpoint, even if it is absent from the current page. The Live tab's indicator always uses Live's error state, including while Feed is selected.
- Sharing decisions reuse the existing permission endpoints. Confirmed outcomes describe permission, not delivery. Pending previews remain masked. Approved values use the existing authorized grant endpoint; hiding discards the value query.
- Friend decisions reuse the Connections controller and policy dialog. A successful acceptance becomes a Connected card when the current connection is returned.

## Pagination and authorization

The API returns 50 timeline records per page by default (maximum 100), merging messages, board posts, and sharing decisions. A signed cursor binds the viewer and a timestamp/record-key boundary. Timestamp ties use deterministic keys, including padded message positions. Chat reads seek the storage timestamp and then reuse the existing directional history cursor; boards and sharing decisions use matching SQL tuple boundaries. New arrivals cannot shift an older page. A new pull refresh starts at the newest records.

Every page enumerates currently authorized sources and rechecks chat ownership and board access after storage reads. Posts and parent roots require the original audience. The head's current source and owned-agent lists remove revoked cached records. No raw grants or hashes are included in Activity. Storage work retains its bounded deadline and concurrency; an unread source fails the page instead of advancing a cursor past missing history. No new database or migrations are introduced.

Activity has no URL search parameters. Legacy window URLs redirect to `/dashboard/activity`.

## Verification

The pagination API tests traverse 1,005 year-old messages beyond the former cap, preserve ties across both directions, reject tampered and cross-viewer cursors, exclude new arrivals from older pages, and paginate tied board/sharing records without gaps. Existing ownership, board audience, parent-context, and decision tests remain covered.

Client tests cover successive cursor fetches, manual snapshot refresh, pull reset, failed-cursor retry, cached-source revocation, touch thresholds and cancellation, trackpad refresh, gesture cleanup, and bounded TanStack rendering. Browser testing uses the actual dashboard route with an isolated paginated fixture API; production authorization is verified separately in server tests.

2026-09-15 validation: all 504 web tests and 87 relevant server tests passed. A subsequent regression check also covers server preview ordering without reconnecting. Both packages passed typecheck, lint, and formatting; the production web build passed. Browser checks at desktop and 320px verified server page fetches, stable scroll position as pages append, top-edge refresh feedback and reset, no horizontal overflow, and no console errors.

PR: https://github.com/tonyf/yello/pull/184. Hosted CI must pass for the delivered commit.

## Visible chat subscriptions (2026-09-15)

Refresh contract: swarm posts and the overall Feed snapshot change only on pagination or explicit refresh. Chat previews update periodically in place. Visible active chats may stream, through one multiplexed SSE endpoint. Rapid scrolling must not cause repeated reconnects. Live contains chat messages only.

The implementation retains the initial chronological read and cursor pagination, adds a batch latest-message endpoint and a chat-only history endpoint, and multiplexes selected directional S2 sessions. The client debounces visible-source changes for 350 ms with a two-second minimum between changes, polls visible previews every 15 seconds, and tails chats active within the past minute. Hidden pages close streams immediately. Per-chat resume positions survive subscription changes. No database schema/index, Redis fanout, release, or deployment changes are part of this interim optimization.

Terminal stream errors remain visible in Live while preserving loaded messages. Recovery obtains a fresh authorized snapshot and replaces the failed cursors before reconnecting after 15 seconds, backing off to 30 seconds for repeated failures. This can resume current delivery after a history gap; it cannot reconstruct unavailable storage records. Access failures stop the subscription and refresh authorization. Hiding the page cancels recovery.

Tests exercise twelve rapid visibility changes producing one subscription update, reordered IDs and preview results without reconnects, immediate hidden-page cancellation, idle expiry, and per-chat cursor resumption across transport reconnects. Browser fixture verification confirmed a streamed message replaces its card preview in place, scrolling loads history without additional subscriptions, and Live contains only chat rows. The initial snapshot and explicit history/refresh reads still enumerate authorized sources and read S2; this change removes recurring whole-feed refresh work, not the initial read fanout.

2026-09-15 input/error follow-up: 14 focused component tests passed for touch gestures, ignored mouse dragging, wheel overscroll, initial Live failure with table headers, and retry. Browser fixture verification confirmed the failed Live table layout.

2026-09-15 Live/release follow-up: 17 focused tests passed. The stuck wheel release was reproduced by rerendering the parent with a new refresh callback while a pull was ready; retaining the latest callback behind a stable gesture lifecycle fixes it. Live uses a plain virtual scroll container, keeps table headers during loading/errors, and retries transient failed history reads every 15 seconds only until recovery. Successful history reads remain passive while chat streams supply updates.

Final follow-up validation: all 509 web tests, web typecheck, lint/format, and production build passed. Browser verification observed Live recovering from a failed initial read without user input and a desktop wheel pull returning from ready to idle.

2026-09-15 physical trackpad follow-up: three captured swipes showed continued wheel events for up to 1.4 seconds. Resetting the release timer on every event held the pull through the momentum tail; zero vertical movement at the end of a diagonal swipe could cancel an armed refresh. Wheel input now releases after sustained deceleration (48 ms below 65% of the gesture peak) or 120 ms of quiet, then ignores the remaining tail until the gesture ends. Recorded delta/timestamp fixtures cover all three swipes; each releases before 500 ms and refreshes once. The browser provides no finger-up signal for wheel input, so deceleration is an explicit inference rather than an exact physical-release event.

2026-09-15 responsiveness follow-up: two additional failing regressions exposed premature momentum consumption before the refresh threshold and a second swipe being discarded while the previous tail continued. The wheel controller now consumes a tail only after an armed refresh, retains gentle input below the threshold, and accepts fresh acceleration above the consumed tail after release. All 12 gesture tests (including the three captured traces), typecheck, lint/format, and build pass. Three consecutive browser scroll gestures each issued a new head read and returned to idle.

2026-09-15 review follow-up: addressed review 5216124973. Request histories load incrementally, resolved-request links select visible history, terminal stream failures surface and recover from fresh cursors, historical cards merge in chronological order with viewport anchoring, and failed contact/request refetches retain cached data. All 526 web tests, typecheck, lint/format, and production build passed. Regression tests cover 300 requests across six pages, retained data on failed refresh, history links, terminal errors and hidden-page cancellation, and an interleaving insertion preserving the visible card's exact viewport offset. Browser verification observed a forced history-gap error retaining Live rows and recovering automatically after 15 seconds.

2026-09-15 second review follow-up: addressed review 5216386006. All 533 web tests and 63 relevant server tests pass, including real Postgres-compatible queries for recent resolutions of old requests, timestamp ties, and direct connection ordering with an active organization. Web tests verify older-root selection outside the first board page and independent Live/Feed failures. Both packages pass typecheck and lint/format; the production web build passes. No migration or release is part of these fixes.
