# Yello Server

## Account-linked product analytics

Set these runtime variables on the server service (not the web build):

| Variable | Purpose |
| --- | --- |
| `POSTHOG_API_KEY` | Existing project capture token (`phc_…`) |
| `POSTHOG_HOST` | Ingestion origin, `https://us.i.posthog.com` for Yello |
| `POSTHOG_PROJECT_ID` | Project ID, `599013` for Yello |
| `POSTHOG_API_HOST` | Management API origin, `https://us.posthog.com` for Yello |
| `POSTHOG_PERSONAL_API_KEY` | Server-only personal API key restricted to the project with `person:write` |

Account-linked collection stays disabled unless all five are configured. People can save
either preference while collection is unavailable; consent alone does not enable
collection. Refusal and withdrawal remain available. Do not expose the personal key through a Vite
variable, browser response, log, or checked-in configuration. The old
`VITE_POSTHOG_PROJECT_TOKEN` and `VITE_POSTHOG_HOST` build variables are unused.

Run the normal Drizzle migration before deploying. New and existing accounts
start with no consent. The preference and minimal choice history record the
wording, version, time and person making each choice. Only authenticated humans
can change their own preference; organization administrators cannot consent for
members. Optimistic concurrency rejects choices based on an outdated revision.

The capture API checks the current grant and strict event schema for every send.
It holds a row lock until PostHog acknowledges ingestion, so withdrawal cannot
commit and then be followed by forwarding under the retired grant. Requests have
a five-second provider timeout. Failed events are dropped rather than queued.
Each new opt-in gets a fresh opaque analytics identity linked to the account in
Yello; a delayed deletion cannot erase a subsequent grant's events.

Database triggers queue retired identities on withdrawal and account deletion.
Refusal and account deletion also queue the account ID used by the former browser
integration. The server worker submits PostHog person, event, and recording
deletion, retaining failed jobs with bounded exponential retry. A validated 202
means PostHog accepted asynchronous deletion; it is not proof of completed erasure.
Monitor `Analytics deletion will retry` warnings and the `analytics_deletion`
queue. A response with no matching person is retried, then retained as
`needs_review` after five attempts. The retry limit controls workload; it is not
proof that ingestion has settled or deletion completed. Investigate those records
using PostHog's deletion status/support before clearing them; set status back to
`pending` and next_attempt_at to now() to retry after resolving the cause.
Preference and choice records cascade on account deletion; pending provider
deletion jobs survive until accepted.

Before production activation, verify a synthetic account's opt-in, refusal,
withdrawal, account deletion and cross-device behavior, and check PostHog's
[deletion status](https://posthog.com/docs/api/persons#list-all-persons-deletion-status).
Sources: [capture API](https://posthog.com/docs/api/capture),
[bulk deletion API](https://posthog.com/docs/api/persons#create-persons-bulk-delete).


## Server usage events

`POSTHOG_API_KEY` and `POSTHOG_HOST` also enable unlinked server usage events.
This separate stream records individual action and outcome events through
`posthog-node`; PostHog performs all counting and aggregation. It does not use
saved analytics preferences or the personal API key. Missing either capture
variable disables the stream.

Each event gets a fresh random identity. A strict schema accepts only event
names and closed category values; it excludes user/resource IDs, request
context, content, and free-text errors. GeoIP and person-profile processing are
disabled. Capture uses the SDK's bounded background queue, retry transport, and
a two-second shutdown budget. Delivery is best effort, not an audit ledger.

See the [event contract](../../docs/design/aggregate-usage-analytics.md) for
commit boundaries, exclusions, and dashboard formulas. Filter PostHog events by
`source = server_usage`; use total event counts, not unique-user metrics.
Verify synthetic events in PostHog after provider setup is complete. No schema
migration is needed for this stream.
