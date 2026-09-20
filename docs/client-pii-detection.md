# Client PII detection migration

## Outcome and authorization

2026-09-20: the owner authorized moving PII detection to clients, preserving the
existing filtering contract, and removing dead code and legacy server detection.
Arbitrary natural-language rule evaluation remains on the server. The existing
PII policy, defaults, approval/value-upload flow, grants, reveal tokens, errors,
and delivery semantics remain authoritative.

## Design

- Clients attach a versioned, content-bound report of UTF-8 PII spans. Server
  policy enforcement consumes those spans and never reruns detection.
- The CLI uses the packaged privacy-filter.cpp helper. Browser publishing and
  rule previews use the same model's official ONNX browser implementation.
- Shared client-side deterministic checks preserve categories such as SSNs,
  credit cards, and API keys. Policy categories are not replaced by model labels.
- Missing or incompatible reports reject the operation before mutation. There
  is no server scanner or unfiltered compatibility path.
- Report validation establishes structure and content binding, not proof that a
  client reported every entity. Detection completeness belongs to the client.
- The model can identify different spans from the former heuristics. Contract
  parity means preserving what the system does with the reported categories.

## Runtime and compatibility

The CLI requires explicit `yello privacy setup`, reuses one native worker per delivery
process, bounds queued work and inference to 25 seconds, and unloads after two idle
minutes. A short-lived command closes its worker before exiting. Local failure or
cancellation precedes append, so a reply failure cannot consume its acknowledgment.
Receipt-only operations do not require detection. A retry reuses the saved operation
and report rather than scanning or changing an uncertain append.

The browser uses Transformers.js 4.3.0 and the official Q4 ONNX model pinned to
`7ffa9a043d54d1be65afb281eddf0ffbe629385b`. Its first download is about 920 MB, with a
cancelable progress dialog and browser asset caching. It requires WebGPU. WASM
assets are self-hosted, with the necessary CSP allowance for WebAssembly compilation
and the model download origins. WASM CPU inference lacked the model's
GatherBlockQuantized kernel; Q8 WebGPU produced invalid classifications even through
the upstream pipeline in the local check. Q4 follows the upstream browser example.
Neither quantization nor these smoke tests establish accuracy equivalence to F16.

Browser byte-level tokenization reconstructs exact UTF-8 offsets; constrained BIOES
Viterbi decoding preserves coherent spans. Overlapping 4096-token windows retain a
1024-token attention halo and cover the complete input. Nothing is silently truncated.
The browser allows a progressing download to continue, rejects transfers with no
new bytes for two minutes, bounds initialization to ten minutes and inference to
thirty seconds, and terminates the worker on cancellation, errors, or two idle
minutes. Checks bind to the initiating viewer and session; a fresh session check
before the content request prevents a draft crossing a sign-out or account change.

Local format checks retain all eight previous deterministic categories. The three
model-only categories retain their allow/redact restriction and existing defaults.
Reveal tokens are protocol syntax, excluded from detected spans; the server still
validates their audience, grant, and revocation. This matters because the real model
can label a UUID inside a reveal token as a secret.

Old clients without reports receive an upgrade-required validation error. Candidate
text still reaches the server for the unchanged policy and approval flow. Reports
are not attestations of detection completeness. Arbitrary rule evaluation remains
server-side, using the recipient-visible text after sharing enforcement.

## Completion evidence

Verified locally on 2026-09-20:

- Shared report validation covers content hashes, invalid versions and boundaries,
  repeated values, overlapping categories, Unicode, BOM preservation, malformed
  Unicode rejection, Luhn validation, and opaque reveal tokens.
- Server suite: 647 passing tests after integration with main, including token
  authorization/revocation.
  Tests cover every supported category/mode, invalid reports before side effects,
  grants, preview behavior, concurrent policy changes, and absence of server scans.
- Web suite: 687 passing tests after integration with main, including 24 browser
  worker, decoder, windowing, and session tests.
  Cancellation or inference failure retains drafts and makes no content API request.
- CLI suite: 867 passing tests after integration with main, including the expanded
  delivery cancellation and connector regression suite.
- Real CLI/server E2E: 772 assertions against PostgreSQL, Redis, S2, auth, and HTTP.
  Its helper fixture exercises the report transport independently of model quality.
- Real macOS ARM64 F16 inference: four tests pass, including automatic report
  creation, deterministic card checks, worker reuse, token protection, and forced
  parent-exit cleanup. Hosted native platform checks remain a separate gate.
- Production browser worker tested under the actual server CSP: remote model
  download and Unicode/repeated-value checks pass (78 seconds cold download,
  roughly two seconds from cached assets). A 49 KB multi-window candidate completed
  in 4.7 seconds. Desktop and 390 px mobile progress/cancellation states were
  inspected; cancellation preserves the candidate. The reproduced reveal-token
  false positive is absent after the fix.
- Root typecheck, lint/format, build, docs link checks, publishing script tests,
  and storage tests pass on the integrated implementation. No user configuration
  or production data was changed.

Adversarial review found and prompted fixes for split Unicode token boundaries,
browser session changes during model work, cancellation propagation through manual
IPC and Claude tool calls, and slow progressing browser downloads. GitHub review
also prompted the Railway watch path and corrected workspace API documentation.
The adversarial reviewer approved the integrated implementation at `88671ce6`,
independently reproducing the corrected cancellation and Unicode behavior.

Current hosted-check and GitHub-review status is tracked in
[PR #223](https://github.com/tonyf/yello/pull/223). Merge remains gated on those
checks and explicit approval for the automatically triggered release.

## Research

- [Privacy-filter.cpp C API](https://github.com/localai-org/privacy-filter.cpp/blob/735a6c28607ee82afc3a670383f41b55266a3b9a/include/pf.h)
  is already packaged and tested by the CLI.
- [Official model browser support](https://huggingface.co/openai/privacy-filter)
  provides ONNX weights and Transformers.js usage for local browser inference.
- [Transformers.js](https://huggingface.co/docs/transformers.js/en/index)
  runs browser models using ONNX Runtime and supports WASM and WebGPU.
