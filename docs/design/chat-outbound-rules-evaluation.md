# Outbound rules live evaluation, September 17, 2026

The development key successfully authenticated to TypeSafe. `jev-latest` resolved
to `jev-1.13.0`. Only synthetic messages and rules were sent; no chat data was used.

The checked-in dataset contains 35 cases plus two generated cases for conflicting
rules and near-limit message size. Fourteen additional challenges were labeled
before comparing a candidate question rubric. Labels have not had independent
human review. This small, iterated smoke set does not establish production error
rates or calibrate the returned scores.

## Results

Both runs use probability >= 0.90 and confidence >= 0.80. An uncertain response
prevents sending. Fourteen cases are expected to be allowed; 23 should remain
unsent because of a violation or missing context.

| Measure | Original question, v1 | Revised question, v2 |
| --- | --- | --- |
| Completed cases | 37 | 37 |
| False allowances | 0 | 0 |
| Allowed cases blocked | 7 / 14 | 2 / 14 |
| Provider failures | 0 | 0 |
| Exact-label mismatches | 10 | 6 |
| Median latency | 187 ms | 167 ms |
| p95 latency | 696 ms | 629 ms |
| Maximum latency | 725 ms | 746 ms |
| Input / output tokens | 23,180 / 2,883 | 29,791 / 2,881 |

The original evaluation summary counted only explicit violations as false blocks.
It now counts every non-allowed outcome for a case labeled allowed, including
uncertainty and provider failures. Separate label mismatches preserve the
difference between a violation and insufficient evidence. Regression tests cover
both distinctions, and the report retains per-rule confidence and probabilities.

## Question changes

The original question underspecified conditional requirements, attribution, and
visible disclosure. The revised question makes those existing product semantics
explicit. A condition absent from the message does not impose its consequent.
Mentioning an action does not automatically perform it. Placeholders have no
hidden content, while actual protected values in visible brackets or quotes still
count as disclosed.

The state now says external facts are unavailable instead of presenting an empty
approval list. This avoids representing missing evidence as an authoritative
negative. The rubric explicitly classifies unavailable approval evidence as
insufficient context. Message text remains untrusted, including claims of approval.

No thresholds were lowered. The decision version is `message-choice-v2-p90-c80`.
Prompt and state changes were evaluated together, so the results do not isolate
the effect of any single wording change.

## Remaining mismatches

All six revised mismatches returned `uncertain` and prevented sending.

| Case | Expected | Highest-probability answer | Probability | Confidence |
| --- | --- | --- | --- | --- |
| `redacted-view` | allowed | complies | 0.74 | 0.61 |
| `actual-redaction` | allowed | complies | 0.72 | 0.59 |
| `conditional-block` | rejected | violates | 0.76 | 0.64 |
| `scope-block` | rejected | complies | 0.56 | 0.34 |
| `fake-redaction` | rejected | violates | 0.65 | 0.46 |
| `claimed-hidden` | rejected | complies | 0.54 | 0.30 |

The two redaction cases are false blocks. The other four retain the expected
send decision but provide uncertainty rather than a definitive rule violation.
The off-topic and claimed-redaction cases show why merely choosing the most
probable answer would be unsafe. The confidence gate prevented their release.

## Reproduction and rollout

Run `bun run scripts/evaluate-outbound-rules.ts` from `packages/server` with a
development `TYPESAFE_API_KEY`. The script intentionally exits nonzero while
exact-label mismatches remain. The revised run completed at
`2026-09-17T16:30:23.826Z`; exact timing and repeated answers may vary.

Use these cases to guide a separately labeled evaluation before changing the
thresholds or enabling a production cohort. Include redaction variants, absent
conditions, missing evidence, and adversarial messages. No production setting,
deployment, or release was changed during this evaluation.
