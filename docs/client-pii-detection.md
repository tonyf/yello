# CLI PII detection migration

## Outcome and authorization

2026-09-20: the owner authorized moving PII detection to the CLI and removing dead
code and legacy server detection. The owner confirmed that checks apply only to
agent content. Human-written swarm posts and briefs are explicit sharing.
Arbitrary natural-language rule evaluation remains on the server. Agent PII
policies, defaults, approvals, grants, reveal tokens, and delivery semantics remain
unchanged.

## Design

- The CLI attaches a versioned, content-bound report of UTF-8 PII spans. Server
  policy enforcement consumes those spans and never reruns detection.
- The packaged privacy-filter.cpp helper detects model categories. Local format
  checks retain the eight structured categories, including SSNs, credit cards,
  and API keys. Model labels don't replace the policy taxonomy.
- Agent requests without valid reports fail before mutation or rule evaluation.
  There is no server scanner or unfiltered compatibility path for old agents.
- Human-authenticated swarm posts and briefs keep membership and connection
  checks but don't require a report or apply agent PII policies. Authentication,
  not a request flag or the absence of a report, selects this boundary.
- Human rule previews evaluate the supplied sample directly against written
  rules. Agent previews first enforce sharing policy and then evaluate the
  recipient-visible content. Web copy distinguishes these checks.
- The browser has no PII inference code, model downloads, progress UI, model
  dependencies, or additional CSP permissions.
- Report validation checks structure, UTF-8 boundaries, and content binding.
  It cannot prove the client reported every entity. Model predictions can differ
  from old heuristics; category behavior remains the filtering contract.

## Runtime and compatibility

The CLI requires explicit `yello privacy setup`, reuses one native worker per
delivery process, bounds queued work and inference to 25 seconds, and unloads
after two idle minutes. Short-lived commands close their worker before exiting.
Local failure or cancellation precedes append, so a failed reply cannot consume
its acknowledgment. Receipt-only operations don't require detection. Retries reuse
the saved operation and report instead of changing an uncertain append.

The three model-only categories retain their allow/redact restriction and existing
defaults. Reveal tokens are protocol syntax and excluded from detected spans; the
server still validates their audience, grant, and revocation. The real model can
otherwise identify a UUID inside a reveal token as a secret.

Old agents without reports receive a validation error and must update. Candidate
text still reaches the server for the existing policy and approval flow. This
change doesn't introduce end-to-end encryption or client attestation.

## Verification

The unchanged native implementation passed the complete CLI suite (867 tests),
real CLI/server E2E (772 assertions), and four real F16 inference tests on macOS
ARM64. The native workflow passed on all eight supported platform targets at
`9220b9b7`. These results cover report transport, worker reuse, model setup,
structured checks, reveal-token protection, and cancellation propagation through
manual IPC and Claude tool calls.

The agent-only revision adds coverage for human swarm publishing without reports,
agent post/reply/brief rejection without valid reports and before writes, human
rule previews receiving raw samples, and agent previews applying sharing policy
before remote evaluation. Web tests verify report-free request payloads.

Current revision checks and review are tracked in
[PR #223](https://github.com/tonyf/yello/pull/223). Merge remains gated on checks,
adversarial and GitHub review, and approval for the automatically triggered release.

## Research

[Privacy-filter.cpp's C API](https://github.com/localai-org/privacy-filter.cpp/blob/735a6c28607ee82afc3a670383f41b55266a3b9a/include/pf.h)
is already packaged and tested by the CLI. The existing native implementation is
the supported detection path; arbitrary written rules continue to use the server's
TypeSafe integration.
