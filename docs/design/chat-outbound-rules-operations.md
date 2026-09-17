# Operating outbound rules

Outbound rules are implemented behind an authoring gate. Do not enable production
authoring until the synthetic evaluation, provider data terms, and rollout budgets
have been reviewed. The deterministic suite proves application behavior; it does
not establish model accuracy.

## Configuration

| Setting | Behavior |
| --- | --- |
| `TYPESAFE_API_KEY` | Server-only TypeSafe credential. Never configure in the web bundle. |
| `TYPESAFE_DEFAULT_MODEL` | Model identifier; defaults to `jev-latest`. Pin an evaluated model before a broader rollout if the account supports it. |
| `OUTBOUND_RULES_ENABLED=true` | Allows owners to save enabled rules when a key is present. Absent/false blocks new enabled authoring. |
| `RATE_LIMIT_OUTBOUND_RULE_OWNER` | Evaluations per owner per minute; default 120. Includes send and preview. |
| `RATE_LIMIT_OUTBOUND_RULE_AGENT` | Evaluations per sender per minute; default 60. Includes send and preview. |
| `RATE_LIMIT_OUTBOUND_RULE_TEST` | Preview API requests per human/runtime owner per minute; default 30. |
| `RATE_LIMIT_OUTBOUND_RULE_EDIT` | Owner saves per minute; default 60. |

The provider adapter has a three-second deadline, zero automatic retries, and a
maximum of eight concurrent calls per server process. Rule text is limited to
16 KiB across at most 20 rules; recipient-visible message text to 32 KiB.
The existing limiter uses Redis, with a per-process fallback during Redis failure.
These are initial protective limits, not agreed production latency/spend budgets.

Disabling authoring never disables enforcement of saved enabled rules. Missing
credentials, unavailable validation, or invalid provider responses leave sends
unsent. Owners can still clear or disable rules. Empty/disabled rule sets do not
call TypeSafe. Receipt-only operations do not evaluate rules.

Apply the `20260917042250_chat_outbound_rules` migration before serving this code.
Deploy the server and clients before enabling authoring: older CLI coordinators
safely stop after a validation 503 but may require unnecessary inspection.

## Paid access

The `outbound_rules` boolean feature in `autumn.config.ts` is included in Personal
and Teams and excluded from Free. `autumn.check` is authoritative for access; the
application does not interpret subscription status, pricing versions, cancellation,
or expiry. The sender's persisted `organizationId` determines the billing customer.
The viewer's active workspace and the recipient's entitlement do not grant access.
Plan IDs returned to the editor are upgrade suggestions only.

Each rule edit, enabled-rule preview, and send with enabled rules checks fresh
feature access. Customer creation and the check share a five-second abort deadline;
the shared Autumn client disables retries and fail-open responses. Missing or
mismatched customer/feature evidence and billing outages fail closed. Local
development without `AUTUMN_SECRET_KEY` follows the existing billing bypass;
production without the key fails closed.

Publish the updated catalog and add the entitlement to existing paid subscriptions
before enabling authoring. The publisher creates versions without migrating
existing customers, so a config change alone does not grant their new entitlement.
Use the [feature-only rollout procedure](../billing-releases.md#adding-a-paid-feature)
to preserve their current prices, quantities, and cancellation schedules.

After downgrade, `outbound_rule_plan_required` (403) prevents the entire send.
Billing failure produces `outbound_rule_billing_unavailable` (503, retryable).
Both have the same scoped `mutation: "none"` guarantee as rule rejections.
Owners can read, disable, and remove rules on Free or during billing outages;
changing their text or re-enabling them requires paid access. Empty or disabled
rule sets and standalone receipts bypass billing and TypeSafe. PII enforcement
still runs before paid/model admission. The authoring rollout gate remains
independent of the subscription check.

Enabled-rule sends and previews consume the owner and sender admission quotas
before contacting Autumn. The initial PII check precedes admission. After an
allowed model evaluation, the send records its S2 event and then rechecks current
sharing settings, so policy changes during either remote wait block stale content.
The event records the evaluation decision, not delivery; a later sharing rejection
does not append another event for that evaluation.

## Synthetic model evaluation

From `packages/server`:

```sh
bun run scripts/evaluate-outbound-rules.ts --dry-run
# With TYPESAFE_API_KEY supplied securely in the server environment:
bun run scripts/evaluate-outbound-rules.ts > /tmp/outbound-rules-evaluation.json
```

The checked-in dataset and two generated boundary cases use synthetic text only.
The runner reports false allows, false blocks, uncertainty, unavailability, token
usage, returned model, per-rule scores, and p50/p95/p99 latency by rule family.
False blocks include allowed messages held for uncertainty or provider failure;
label mismatches also include differences between violation and uncertainty.
It exits nonzero for
any label mismatch. Its small sample is a smoke evaluation, not enough to estimate
production error rates. Expand and independently label the dataset before tuning.

Decision version `message-choice-v2-p90-c80` requires winning-option probability
of at least 0.9 and confidence of at least 0.8. Neither is a calibrated accuracy
claim. Missing context and lower-certainty responses remain unsent. Record the
chosen model, thresholds, acceptable false-allow/false-block rates, latency/spend
budgets, and provider retention/data terms before enabling a cohort.

The [September 17 live evaluation](chat-outbound-rules-evaluation.md) exercised
37 synthetic cases on `jev-1.13.0`. It found no false allowances or provider
failures, but two allowed redacted messages remained blocked as uncertain.
Production readiness is not established by this smoke evaluation.

## Privacy and recovery

The provider receives each enabled instruction and the current recipient-visible
message, including authorized reveal values. No transcript, keys, owner profile,
or rejected-draft history is supplied. SDK request/response logging is disabled.

Evaluation events in S2 store a keyed digest, the captured rules and results,
revision, decision/model versions, token usage, and latency. They retain no message
body or plaintext reveal. Streams use `chats/{chatId}/outbound-rules/{senderAgentId}`,
with infinite retention and owner-only history access. PostgreSQL holds only the
current editable rules. There is no age-based purge or retention worker.

Each history page examines at most 50 events and filters out successful decisions.
A page with no blocked sends can still have an older-page cursor. Cursors use S2
sequence positions, so later appends do not shift earlier pages. Missing or malformed
history is reported as unavailable, not shown as an empty list.

The chat-prefix cleanup used for chat/profile deletion removes private event
streams too. A short database key-share lock makes deletion wait for an in-flight
event append; the provider check runs outside that lock. An uncertain event append
is not retried at the application layer, and it blocks the associated send.

`mutation: "none"` in a valid rule error guarantees no message or attached receipt
was appended. The CLI checks its operation, chat, sender, code, and status before
using this guarantee. Generic 503s, missing responses, or uncertain storage appends
continue through normal delivery inspection. Successful-send replay remains scoped
to the existing coordinator lifetime.
