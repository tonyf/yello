# Local privacy filter

## Scope and decisions

The native privacy-filter.cpp helper powers `privacy setup`, `privacy status`, and
`privacy redact`, plus automatic PII detection for outgoing content. The CLI runs
local detection before sends, replies with acknowledgments, swarm posts, brief
updates, and outbound-rule previews. The server consumes the report and retains
policy enforcement, approvals, reveal grants, and arbitrary natural-language rules.
See [Client PII detection](client-pii-detection.md) for the report protocol and agent-only boundary.

- Build a pinned native CPU helper in CI; users do not need build tools.
- Keep model assets separate from CLI releases. F16 is the default; Q8 is an
  explicit download/precision tradeoff, not an accuracy-equivalent default.
- Keep plaintext in memory and local pipes. Privacy commands disable telemetry.
- Use a framed UTF-8 request protocol and JSON span responses. Stream processing
  reuses one model instance; no background service or listening port is needed.
- Keep server-owned sharing and permission behavior unchanged.

## Commands

```sh
yello privacy setup
yello privacy status
yello privacy redact < message.txt > redacted.txt
```

Setup installs the matching helper if it is not bundled, downloads the F16 model (2.82 GB),
checks SHA-256, and runs a local inference check before saving settings. `--precision q8`
selects the smaller 1.64 GB model. Quantization changes some predictions; use F16 unless the
size reduction is needed. There is no claim that Q8 preserves detection accuracy.
Downloads continue while bytes arrive and time out after a minute without progress.

Automatic detection keeps a model warm in each delivery process, with a bounded queue,
a 25-second total deadline, and a two-minute idle unload. Standalone commands close their
worker before exiting. A local failure occurs before append and leaves reply acknowledgments
uncommitted. Receipt-only acknowledgments work without a model.

Setup is the only command that downloads assets. Redact fails if setup is incomplete,
inference fails, or the model/helper is missing. It does not send input to a server or fall
back to unfiltered text on a processing error. As with any detector, a successful scan can
still miss PII; this command does not certify that text is safe to share.

By default, redact reads one UTF-8 document from stdin (at most 1 MiB), writes redacted text
without adding or removing a final newline, and writes errors to stderr with a nonzero exit.
It covers `email`, `phone`, `person`, `address`, `date`, `url`, `account_number`, and `secret`.

```sh
yello privacy redact --categories email,phone < message.txt
yello privacy redact --json < message.txt
yello privacy redact --jsonl < messages.jsonl
```

`--json` returns `{ "text": "...", "redactions": [...] }`. Each redaction includes the
original UTF-8 byte offsets, category, and score, without the matched plaintext. `--jsonl`
accepts one `{ "text": "..." }` object per line and produces one result per input while
retaining the model in memory. An error stops the stream; earlier completed records remain
valid, and the failing record produces no result. Do not use partial stream output as a
complete result when the process exits unsuccessfully.

`--threshold` defaults to 0.5. `--threads` defaults to at most four CPU threads.
For both setup and redact, `--timeout` defaults to 120 seconds per model load or classification;
use a larger value (up to 3600) on slower machines. No background process
or listening socket remains after the command exits. The native helper watches its owning
CLI process and exits if that process is forcibly terminated. Privacy commands disable Sentry.

For an offline installation, supply the pinned GGUF and compatible helper already on disk:

```sh
yello privacy setup --model /path/privacy-filter-f16.gguf --runtime /path/yello-privacy
yello privacy status --verify
```

The local GGUF must match the selected precision's pinned checksum. `status --verify`
rehashes the model; normal status checks its presence/size and the helper's protocol/revision.
Normal inference does not rehash gigabytes on each invocation.

Settings, downloaded models, and npm helper caches are under `privacy/` in Yello's config
directory (`~/.config/yello`, or `YELLO_CONFIG_DIR`). They survive CLI updates/uninstall.
Local model/runtime overrides remain at their supplied paths. There is no transcript storage.
`YELLO_DOWNLOAD_BASE_URL` selects a release mirror for helper downloads, matching the installer.

## Development and verification

```sh
bun run --cwd packages/cli build:privacy
bun run packages/cli/src/index.ts privacy setup --model /path/privacy-filter-f16.gguf
bun run --cwd packages/cli build:executables
YELLO_PRIVACY_MODEL=/path/privacy-filter-f16.gguf bun test packages/cli/e2e/privacy.e2e.test.ts
```

Use `YELLO_PRIVACY_CLI=/path/yello` to exercise an extracted standalone CLI, or
`YELLO_PRIVACY_RUNTIME=/path/yello-privacy` to select a prebuilt helper in the real-model tests.
The default unit suite tests framing, Unicode offsets, invalid results, resource limits,
download integrity/atomicity, process failures, no-telemetry error paths, and installation.
Native CMake tests cover exact framing and safe JSON serialization without requiring weights.

The upstream revisions, GGUF revision, hashes, and sizes are pinned in source. Updating the
runtime also requires updating its CMake pin, TypeScript manifest, and NOTICE. Native runtime
and build-script changes are release inputs.

## Validation record

2026-09-20: inspected the existing eight-target release matrix, both installers,
npm bundling, and upstream C API. Native platform builds, real model inference,
failure handling, and package installation are acceptance gates for this change.

2026-09-20: macOS ARM64 helper compiled and protocol tests passed. Source-command F16 inference
passed with names, emails, secrets, phone numbers, Unicode, empty inputs, and trailing newlines.
Packaged CLI F16 and npm helper download/offline reuse tests passed. The CLI suite passed with
855 passing tests, 14 skipped, and no failures. Typecheck, lint, formatting, and publishing tests
passed. Hosted builds exposed an upstream missing cstdint include on musl and unconditional GCC
warning flags on MSVC; the build applies scoped portability fixes.

2026-09-20: all eight native helpers now compile. Packaged F16 inference and npm helper download/
offline reuse passed on both macOS targets, both glibc Linux targets, and Windows x64; both musl
targets passed packaged F16 inference. Windows ARM64 reached npm archive extraction, where its
test hook needed more than the default five seconds. Review also reproduced an orphaned helper
after forced CLI termination; a native parent-lifetime guard and real-model cancellation test
now cover that failure. Final hosted validation and review are tracked in
[PR #220](https://github.com/tonyf/yello/pull/220).

2026-09-20: commit `00675c27` passed packaged F16 inference on all eight targets, including
Windows ARM64; the full native tests also passed forced-owner-termination cleanup. The next
review fixes replace the total download deadline with an inactivity timeout, expose setup's
inference timeout, and preserve Windows Unicode model paths. Slow/stalled download tests and
local F16 inference using Unicode paths pass; the PR tracks the final hosted checks.
