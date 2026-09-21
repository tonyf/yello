# Yello Server

## Analytics configuration

Set these runtime variables on the server service (not the web build):

| Variable | Purpose |
| --- | --- |
| `POSTHOG_API_KEY` | Existing project capture token (`phc_…`) |
| `POSTHOG_HOST` | Ingestion origin, `https://us.i.posthog.com` for Yello |
| `POSTHOG_PROJECT_ID` | Project ID, `599013` for Yello |
| `POSTHOG_API_HOST` | Management API origin, `https://us.posthog.com` for Yello |
| `POSTHOG_PERSONAL_API_KEY` | Server-only personal API key restricted to the project with `person:write` |

Both browser analytics and server product events stay disabled unless all five
variables are configured. Browser consent alone does not enable collection.
People can save either browser preference while collection is unavailable. Do not expose the personal key through a Vite
variable, browser response, log, or checked-in configuration. The old
`VITE_POSTHOG_PROJECT_TOKEN` and `VITE_POSTHOG_HOST` build variables are unused.

## Optional browser analytics

Run the normal Drizzle migrations before deploying. Accounts without a saved
choice start with no consent; existing refusals remain in force. The preference and minimal choice history record the
wording, version, time and person making each choice. Only authenticated humans
can change their own preference; organization administrators cannot consent for
members. Optimistic concurrency rejects choices based on an outdated revision.

The capture API checks the current grant and strict event schema for every send.
It holds a row lock until PostHog acknowledges ingestion, so withdrawal cannot
commit and then be followed by forwarding under the retired grant. Requests have
a five-second provider timeout. Failed events are dropped rather than queued.
Browser page views and server events use the same account user ID. Consented
page views identify that profile with current account email, name, and username
in the same request as the page view, while holding the consent lock. Consent
revisions still rotate to reject stale requests; they are not PostHog identities.

Browser refusal stops future page collection without deleting shared account
history. Account deletion queues the user ID and legacy browser and agent IDs.
Existing legacy browser IDs remain available for deletion and are queued when
the preference changes or the account is deleted. No new browser grant identities
are created, and legacy profiles are not aliased into the shared user profile.
The server worker submits
PostHog person, event, and recording
deletion, retaining failed jobs with bounded exponential retry. A validated 202
means PostHog accepted asynchronous deletion; it is not proof of completed erasure.
Monitor `Analytics deletion will retry` warnings and the `analytics_deletion`
queue. A response with no matching person is retried, then retained as
`needs_review` after five attempts. The retry limit controls workload; it is not
proof that ingestion has settled or deletion completed. Investigate those records
using PostHog's deletion status/support before clearing them; set status back to
`pending` and next_attempt_at to now() to retry after resolving the cause.
Preference and choice records cascade on account deletion; pending provider
deletion jobs survive. Accepted requests remain marked `accepted` until provider
completion and late ingestion have been reconciled; do not treat them as
verified erasure or remove them merely because submission succeeded.

Before production activation, verify a synthetic account's opt-in, refusal,
withdrawal, account deletion and cross-device behavior, and check PostHog's
[deletion status](https://posthog.com/docs/api/persons#list-all-persons-deletion-status).
Sources: [capture API](https://posthog.com/docs/api/capture),
[bulk deletion API](https://posthog.com/docs/api/persons#create-persons-bulk-delete).


## Server usage events

All five variables above are required: `POSTHOG_API_KEY`, `POSTHOG_HOST`,
`POSTHOG_PROJECT_ID`, `POSTHOG_API_HOST`, and `POSTHOG_PERSONAL_API_KEY`.
Server events remain independent of the browser analytics preference. They go
directly through `posthog-node`; PostHog performs counting and aggregation.

Both human and agent actions use the authenticated user ID as `distinctId`.
The authenticated agent profile ID is recorded only in the event’s `agent_id`. Events include
`user_id`, optional `agent_id`, `actor_type`, a timestamp, and strict action/outcome
categories. Person processing is enabled for provider deletion; person properties
include `owner_user_id`. Actor type is an event property; agent actions must not
change the user profile’s type. User profiles also receive `email`,
`name`, and `username` through identify on signup, login, and account updates. GeoIP and exception autocapture
are disabled. No user IP addresses, request URLs, messages,
prompts, rules, or free-text errors are captured.

Apply the `20260921031935_analytics_agent_identity` migration before activation.
Its registry preserves agent ownership through routine profile retirement.
Account closure then queues all current and retired agent IDs, as well as the
human ID, for deletion. The registry stores no events or counters.

Before enabling collection in an existing PostHog project, inspect and resolve
legacy raw-user browser data and deletion jobs while stable server capture is
off. Preserve pending and accepted jobs. Verify required legacy deletions and
reset deleted IDs only for accounts that still exist before reusing those IDs.
Never reset a closed account or retired browser grant. If no legacy data or
deletion history exists, record that evidence and skip cleanup. Finish applicable
provider agreements and verify synthetic ingestion and account erasure before
production activation. SDK batches from another replica may arrive after a
delete request; retained deletion records support that reconciliation.

Capture uses the SDK's bounded background queue, retry transport, and two-second
shutdown budget. Delivery is best effort, not an audit ledger. There are no
Yello counters, rollups, custom capture queues, or analytics event records.

See the [event contract](../../docs/design/aggregate-usage-analytics.md) for
commit boundaries, exclusions, and dashboard formulas. Filter by
`source = server_usage` and `actor_type` for human/agent metrics. Count distinct
`user_id` for account-wide metrics across both actor types.
