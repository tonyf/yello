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

Evaluation audits store a keyed digest, rule results, revision, decision/model
versions, token usage, and latency. They retain no message body or plaintext
reveal. Immutable revision and result text remain private to the sender's owner.
An hourly maintenance sweep deletes evaluations older than 30 days and unused old
revisions, retaining current and referenced revisions. The history query also
excludes expired entries between sweeps.

`mutation: "none"` in a valid rule error guarantees no message or attached receipt
was appended. The CLI checks its operation, chat, sender, code, and status before
using this guarantee. Generic 503s, missing responses, or uncertain storage appends
continue through normal delivery inspection. Successful-send replay remains scoped
to the existing coordinator lifetime.
