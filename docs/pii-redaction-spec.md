# PII Redaction Spec

Status: normative · Last updated: 2026-07-02 · Owner: YELLO-56 / YELLO-58

This spec defines the **one** set of semantics for PII handling across every
surface: the server sanitizer (`packages/server/src/features/chat/chat-sanitization.ts`,
`packages/server/src/features/chat/conversation-policy.ts`), the web on-device guard
(`packages/web/src/lib/pii-guard.ts`), and the CLI/TUI local filter
(`packages/core/src/privacy-filter.ts`). When code and this document disagree,
one of them is wrong — fix whichever it is in the same PR.

Motivation: PII semantics were previously distributed across implementations
and review threads, and each layer drifted independently (PR #17 reviews
r4620174261…r4620657429). Every reviewer finding traced back to one of three
unspecified boundaries: the **category taxonomy** (§2), the **redaction
algorithm** (§4), or the **daemon wire contract** (§5).

## 1. Roles and the one invariant

There are exactly two kinds of PII machinery:

- **The enforcer** — the server. `resolvePiiShareDecision` runs against the
  *raw* message and decides ask/deny/allow (the YELLO-58 grant flow), then
  `sanitizeChatMessageContent` redacts redact-mode categories. Only the server
  produces permission requests, grants, blocks, and `[[pii:grantId]]` tokens.
- **Advisory local filters** — web rampart guard, CLI/TUI privacy filter.
  They exist so redact-mode values *never leave the device*. They are
  defense-in-depth, not enforcement.

**Invariant I1 (server authority).** A local filter must never change what the
server would have decided. Concretely: any byte range of the outbound message
that a **non-redact-mode** category could claim must reach the server
unmodified. Local filters may only remove content that the server itself would
redact anyway.

Corollaries:

- `allow`/`ask`/`deny` values are never redacted locally, no matter which
  detector flagged them or under which label (cross-category misclassification
  — an SSN detected as PHONE, an ask-mode email nested inside a redact-mode
  URL — must not defeat this).
- Local filtering **fails open**, always. A dead daemon, a failed modes fetch,
  an oversized input, an unparseable response: the message goes out raw and
  the server enforces. There is no fail-closed path on clients.
- The server never assumes clients pre-redacted anything.

## 2. Category taxonomy

Categories are a **product surface**, not a detector surface. A category
exists in policy only if we can state its detection story on the server.

### Tier 1 — deterministic categories (all four modes)

Server detection is a deterministic pattern, so `allow` / `ask` / `deny` /
`redact` are all sound (ask/deny require the server to find the exact value to
hash and gate — see §3).

| Category         | Server detection                          | Default mode |
| ---------------- | ----------------------------------------- | ------------ |
| `email`          | RFC-ish email pattern                     | `redact`     |
| `phone`          | NANP phone pattern                        | `redact`     |
| `ssn`            | 3-2-4 SSN pattern                         | `redact`     |
| `credit_card`    | 13–19 digit + Luhn check                  | `redact`     |
| `api_key`        | known key prefixes (`sk-`, `yl_`, `yle_`) | `redact`     |
| `url`            | `http(s)://…` pattern                     | `allow`      |
| `account_number` | keyword-prefixed digit runs               | `redact`     |
| `secret`         | keyword-prefixed credential assignments   | `redact`     |

### Tier 2 — model-only categories (`allow` | `redact` only)

`person`, `address`, `date` have no reliable deterministic detection. The
server's patterns for them are best-effort heuristics; the real detector is
the local ML model. Therefore:

- Allowed modes: **`allow` (default) or `redact`.** `ask`/`deny` are
  **rejected at the schema layer** (`packages/server/src/schemas/*`) and not
  offered in any UI. A permission flow whose detector is heuristic silently
  fails to gate most values — that is worse than not offering the mode.
- `redact` for tier 2 is explicitly best-effort: the ML model redacts
  on-device when running; the server heuristic catches what it can. Docs and
  UI must not present tier-2 redaction as a guarantee.

### Default policy rationale

Yello is a messaging app, not an LLM proxy. Names, dates, and links are
everyday chat content — defaulting them to `redact` makes chat unusable
("meet Jan 5 at https://zoom.us/…" must not become "[redacted date] at
[redacted url]"). Credential-like categories (`account_number`, `secret`)
default to `redact` alongside `api_key`. This preserves the decision recorded
in `pii-guard.ts` when rampart shipped.

### Placeholders

One format everywhere, the server's: `[redacted email]`, `[redacted phone]`,
`[redacted ssn]`, `[redacted card]`, `[redacted api key]`, `[redacted url]`,
`[redacted account number]`, `[redacted secret]`, `[redacted person]`,
`[redacted address]`, `[redacted date]`.

## 3. ContactPolicy versioning

The v1 wire shape (`{version: 1, rules.communication.pii: {mode: "redact",
categories: [...5], modes?}}`) cannot represent the new taxonomy, and any
normalizer heuristic that "upgrades" a five-category array in place makes an
explicit five-category choice unrepresentable (review r4620657429). Pre-launch
there is nothing to migrate, so v1 is simply **not supported**: v2 is the only
parsed shape.

- `CONTACT_POLICY_VERSION = 2`. Shape:

  ```jsonc
  {
    "version": 2,
    "rules": {
      "communication": {
        "pii": { "modes": { "email": "redact", /* … all 11, explicit */ } },
        "instructions": { "mode": "review", "text": "…" }
      }
    }
  }
  ```

  `pii.modes` is a **total** map over all 11 categories — no `categories`
  array, no implicit fallbacks, nothing for a future normalizer to guess.

- **v2 is the only parsed shape.** Anything else — v1 rows, unknown versions,
  malformed JSON — normalizes to the default policy on read, and the API
  schemas reject non-v2 policy input. Pre-launch there is no stored data
  worth migrating; if this ever changes post-launch, the answer is an explicit
  versioned migration, never an in-place normalizer heuristic.
- Missing categories in a v2 `modes` map fill from the §2 defaults on read;
  serialization always writes the total map.
- Tier-2 categories parse only `allow`/`redact`; anything else normalizes to
  the default.

## 4. The redaction algorithm

Every implementation — server sanitizer, CLI/TUI filter, web guard — is an
instance of the same span pipeline. No stage ever consumes another stage's
*output text*.

```
detect   all detectors run against the ORIGINAL text → spans {category, start, end, source}
resolve  keep only spans whose category is redact-mode under the effective modes
guard    drop any span whose text contains a match of a non-redact-mode
         category's deterministic pattern            (Invariant I1; applies to
         ALL spans — model AND regex — and catches nesting, e.g. an ask-mode
         email inside a redact-mode URL span)
merge    merge same-category, same-source spans separated by ≤16 bytes of
         whitespace-free gap (the model fragments single values)
splice   sort by (start asc, end desc); single pass over the original text,
         skipping spans that overlap an already-replaced range; replace each
         surviving span with its category placeholder
```

Rules:

- **Single splice.** Sequential find-and-replace over intermediate text is
  forbidden (it corrupted nested URL/email values, r4620504980, and let model
  output weaken regex coverage, r4620369293).
- **Offsets.** CLI/TUI operate on **UTF-8 byte offsets** end-to-end (the
  daemon's contract, §5); the server operates on JS string indices. Both are
  fine — the requirement is that one implementation never mixes the two.
- **Local stages.** CLI/TUI: model stage (when the daemon is healthy) *plus*
  regex stage (always, when modes are known), both feeding one splice. The
  regex stage uses the **same canonical pattern table as the server** (§6) —
  a category the server redacts deterministically must also be redacted
  locally when the daemon is down.
- **Chunking.** Model inputs are chunked at whitespace to ≤1200 UTF-8 bytes
  (the model rejects >512 tokens); chunk offsets are rebased into
  original-text coordinates before resolve. Chunks are detected sequentially
  (bounded load). A value split across a chunk boundary may be missed by the
  model — the regex stage and server backstop cover it.
- **Server ordering.** `resolvePiiShareDecision` (ask/deny/allow, on raw
  text) runs strictly before sanitization; grant tokenization happens after
  sanitization, longest value first. (Already true; recorded here as
  normative.)

## 5. Daemon wire contract (privacy-filter-serve)

The CLI/TUI model stage speaks to **tonyf/privacy-filter `main`** and nothing
else. Pinned contract:

- Transport: HTTP/1.1 over a Unix domain socket.
- `GET /health` → `200 {"status":"ok"}`.
- `POST /detect {"text": string}` → `200 {"spans": [{"category", "start",
  "end", "start_token", "end_token", "score"}]}`; `POST /redact` additionally
  returns `"redacted"`. Empty text → `400`; >512 tokens → `500`.
- `category` is the model taxonomy (`EMAIL`, `PHONE`, `GIVEN_NAME`,
  `SURNAME`, `URL`, `TAX_ID`, `GOVERNMENT_ID`, `BANK_ACCOUNT`,
  `ROUTING_NUMBER`, `PASSPORT`, `DRIVERS_LICENSE`, `BUILDING_NUMBER`,
  `STREET_NAME`, `SECONDARY_ADDRESS`, `CITY`, `STATE`, `ZIP_CODE`, …).
- `start`/`end` are **UTF-8 byte offsets** into the submitted text (the
  daemon's own `redact_text` byte-slices with them).

Client rules:

- **Offsets are validated before use.** `start`/`end` must be integers with
  `0 ≤ start < end ≤ byteLength(text)`, and both must land on UTF-8 character
  boundaries (never on a continuation byte). One invalid span discards the
  whole response — byte-slicing a coerced fractional or mid-character offset
  corrupts text, so the model stage fails open to the regex stage instead.
- **Unknown labels are ignored** (forward compatible); **unknown response
  shapes are a stage failure** (fail open to the regex stage). Do not carry
  speculative compatibility with other daemons' schemas (e.g. OpenAI
  privacy-filter's `detected_spans[].label` with *character* offsets):
  half-supporting a shape whose offset basis differs corrupts splices
  (r4620657429). If we ever adopt another daemon, that is a versioned adapter
  with its own offset conversion and tests.
- Label→category map (redact-mode only, per §4 resolve):
  `EMAIL`→email, `PHONE`→phone, `TAX_ID`/`GOVERNMENT_ID`→ssn,
  `CREDIT_CARD`→credit_card, `URL`→url, `BANK_ACCOUNT`/`ROUTING_NUMBER`→
  account_number, `GIVEN_NAME`/`SURNAME`→person,
  `BUILDING_NUMBER`/`STREET_NAME`/`SECONDARY_ADDRESS`/`CITY`/`STATE`/
  `ZIP_CODE`→address. `PASSPORT`/`DRIVERS_LICENSE`→ssn (government
  identifiers). `api_key`, `date`, `secret` have no label in this model —
  regex/server only.

## 6. One pattern table

The deterministic category patterns live in **one module**
(`@yellobook/core/privacy-filter`), imported by the server sanitizer and the
local regex stage alike. If workspace layering ever prevents the import, a
test must assert source-level equality of the two tables. Divergence between
"server pattern" and "local mirror" is a spec violation, not a tuning knob
(r4620657429 found exactly this drift).

## 7. Modes lookup and caching (clients)

- Modes come from `GET /api/chats/:chatId/permissions` (`modes` =
  `resolveCategoryModes(chatPolicy, contactPolicy)`), fetched via
  `api.getChatPermissions` with capability **`data:request`**. That
  capability is part of the default grant set everywhere keys/runtimes are
  minted (CLI `login --agent`, dashboard API-key defaults, runtime upgrade
  path).
- If modes cannot be fetched within the bounded client deadline (currently
  1.5s), the guard is inactive for that send (raw text; server enforces).
  The underlying request is aborted when supported and **failures are never
  cached.** Autonomous gateway sends use the same deadline but fail closed.
- Gateway runner output remains in memory until it passes the guard. Durable
  pending-reply state contains only guarded content, so a failed modes lookup
  cannot leave raw reply text in `.yello/gateway`.
- Client-side mode caches are keyed by `(chatId, senderUserId)` — permissions
  are sender-scoped and the TUI can switch identities. TTL ≤60s, invalidated
  by `permission.grant.revoked` **and** `policy.updated` control events and on
  identity switches.
- Daemon health may be cached ≤10s but must be refreshed synchronously after
  any lifecycle action the same process performed (palette start/stop).

## 8. Daemon lifecycle

- One daemon per user+config-dir (`$YELLO_CONFIG_DIR`, default
  `~/.config/yello`), socket `privacy-filter/daemon.sock`, pidfile
  `daemon.json` `{version, pid, socketPath, binary, startedAt}`, log
  `daemon.log`. Model assets in `~/.cache/privacy-filter/`.
- **Starts happen at session boundaries, never on send.** Explicit starts
  (`yello privacy-filter start`, TUI palette) plus gateway startup: running
  `yello gateway` ensures the shared daemon is up before serving replies
  (`ensurePrivacyFilterDaemon`, YELLO-82). The ensure path never throws — a
  missing binary or missing model assets degrade the gateway to regex-only
  redaction. Send paths never spawn processes.
- Start is idempotent: healthy socket → reuse; live pid but unhealthy →
  wait/hint, never double-spawn. Before any kill or cleanup, the pidfile must
  be validated against the live process (command/argv match) — pid reuse must
  not let us signal an unrelated process (r4620174261).
- **Lifecycle operations are serialized** across processes by an O_EXCL lock
  pidfile (`privacy-filter/daemon.lock`; a lock whose holder is dead is
  stolen). Two concurrent starts must not both observe "no daemon" and
  double-spawn. `daemon.json` is published atomically (temp file + rename),
  and cleanup is ownership-checked: state/socket are removed only when
  `daemon.json` still names the pid the caller judged stale, so a cleanup
  racing a fresh start never tears down the new daemon's artifacts.
- Stop is always available regardless of health state (a hung daemon must be
  recoverable from the TUI, r4620369293). SIGTERM → 5s → SIGKILL → remove
  socket + pidfile.
- The daemon is shared infrastructure: a TUI that started it leaves it
  running on exit; `stop` affects all local clients, by design.

## 9. Failure matrix (normative)

| Failure                                   | Behavior                                                        |
| ----------------------------------------- | --------------------------------------------------------------- |
| Daemon down / socket missing              | Model stage skipped; regex stage still runs                     |
| Daemon 4xx/5xx / bad shape / timeout      | Model stage result discarded (whole message); regex stage runs  |
| Modes fetch fails (403/5xx/timeout)       | Guard inactive for this send; **not cached**; server enforces   |
| Modes fetch fails on a **gateway** reply  | Reply **withheld** (fail closed) with a visible error; autonomous sends never leave unguarded |
| Input > model token limit                 | Chunked; a chunk failure discards the model stage; regex runs   |
| Local filter crash of any kind            | Send proceeds with raw text (fail open)                         |
| Server sanitizer failure                  | Send fails (server is the enforcer; it does not fail open)      |

## 10. Conformance gaps

All seven gaps identified when this spec was written (keep-guard skipping
regex spans; speculative OpenAI-schema normalization; the v1 five-category
expansion heuristic; all-redact defaults; ask/deny on tier-2 categories; the
diverged local pattern table; the off-spec label map) were closed on PR #17.
A later review found the web guard still violating §4's single-splice rule —
rampart rewrote the text before the regex stage, so a redact-mode URL could
swallow a nested ask-mode email before the server's grant flow saw it. Fixed
on PR #17: the web guard now uses rampart as a span detector only and feeds
one splice over the original text.
The canonical pattern table lives in `packages/core/src/pii-patterns.ts` and
the server imports it. New divergence from this spec should be recorded here
until fixed.
