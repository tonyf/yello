# CLI UX / agent-experience review

## High: contract breaks that hit agents directly

### 1. Two different JSON envelopes, and the skill only documents one — RESOLVED

Resolved by the gunshi migration: `src/index.ts` passes `renderHeader: null` and
`renderValidationErrors: null`, catches what `cli()` throws, and renders it through
`describeCliError` into the CLI's own format — `formatJsonError` under `--json`, `Error:` lines
otherwise. There is one envelope again.

Bunli emitted its own envelope for everything that happened outside command handlers:
flag-validation errors (even when `--json` was passed — `withJsonErrors` never runs),
unknown commands, and — because bunli auto-switched to JSON on non-TTY stdout — *all* help
and error output when an agent piped the CLI without `--json`.

Verified at the time: `chats read --limit banana --json` printed
`{"ok":false,"error":{"kind":"validation","name":"BunliValidationError",...}}` — no
`formatVersion`, no `code`, a different shape from `jsonError()`. SKILL.md promises
`{formatVersion, ok: false, error}` for failures unconditionally, so an agent parsing per the
skill mis-handled every pre-handler failure. The same command now emits the documented
envelope.

### 2. Unknown flags are silently ignored — RESOLVED

Resolved by the gunshi migration: `cli()` runs with `strict: true`, so an unknown flag is fatal,
and `suggestFlag` in `src/lib/cli-errors.ts` offers the nearest known flag on a near miss.

Verified before the migration: `yello skill path --bogus-flag whatever` exits 0. The practical traps:

- `--no-checkpoint` (the natural guess; the real syntax is `--checkpoint false`) silently
  no-opped while the checkpoint still advanced.
- A typo'd `--folow` turns a long-lived stream into a one-shot read.
- `--tag` misspelled on `contacts list` returns the unfiltered list with `ok: true`.

For an agent, wrong-data-with-success is the worst failure mode. Unknown flags should be
fatal.

### 3. `login --agent` has no `--json` and silently mutates visibility

The one command every agent must run first has no `--json` (nor does `logout`), so
bootstrap is scrape-the-checkmark. A follow-up `whoami --json` works, but the skill
doesn't say that's the pattern.

Worse, the "Already authorized" path silently PATCHes visibility: `runAgentLogin`
recomputes `isPublic` from flags/env (default private) and calls `updateAgent` even when
nothing was asked (`src/commands/login.ts`, the `missingCapabilities.length === 0`
branch). The skill tells agents to publish with `agents update --public true` and to
re-run `login --agent` per session — following both instructions flips a published agent
back to private with no output saying so.

## Medium: consistency drift

### 4. Positionals are invisible in every generated surface — RESOLVED

Resolved by the gunshi migration: every command declares its positionals as real
`type: "positional"` args, gunshi's own `--help` renders them, and `src/lib/manifest.ts` gives
`--llms` a signature column and `--llms-full` an Arguments table per command.

Before the migration, `--help`, `--llms`, and `--llms-full` all rendered "Usage: … [options]" and an options table
only — yet the CLI leans on positionals heavily: `contact-requests accept <id>`,
`contacts tag <handle>`, `chats send [message]`, `orgs invite <slug> <email>`,
`orgs teams create <slug> <name>`, `contacts list [query]`. Only `gateway` and `skill`
work around it by stuffing usage into the description. Anyone (human or agent) without
SKILL.md has to guess.

### 5. Competing idioms for the same concepts

- Daemon control: `privacy-filter start|stop|status` are subcommands;
  `gateway --stop|--status` are flags on the run command.
- ~~`orgs teams` is a positional mini-dispatcher (`teams [create|delete] <slug> …`) while
  `agents keys` is a real group.~~ Resolved: the `orgs teams` CLI surface was removed; teams
  remain managed from the web dashboard.
- Id addressing: positional (`contact-requests accept <id>`) vs required flag
  (`chats read --chat`) vs both mixed in one command
  (`chats approve --chat <chatId> <requestId>`).
- Visibility: `agents create`/`login` use paired `--public`/`--private` flags;
  `agents update` uses valued `--public true|false`.
- The acting-agent flag is `--as` everywhere except `chats permissions --agent`.

### 6. JSON `command` names drift from the invoked path

`chats approve` reports `chats.permissions.approve`, `chats revoke` reports
`chats.grants.revoke`, `contacts list` reports `contacts.accepted.list` while its siblings
are `contacts.tag`/`contacts.remove`. Agents keying off `command` need a mapping table
nothing documents.

### 7. `classifyError` string-matches server prose

`src/lib/json-contract.ts:391` matches copy like "These agents are already contacts" and a
regex over "…not found" variants. The skill's entire error table hangs off these codes, so
a server copy edit silently downgrades errors to code-less. The server already returns
explicit codes for the PII cases; extending that to the rest and deleting the classifier
would make the contract robust.

### 8. Vocabulary drift in handle/id addressing

Three file-local `parseAgentHandle` copies disagree in their error text
(`<username>/<agent-username>` vs `<owner>/<agent>`), and "user ID" appears where an agent
id is meant (`contacts remove` description, `src/lib/relationships.ts:141`,
`directAgentSelector`'s `user_id` kind that gets assigned to `targetAgentId`). Pick
"owner/agent handle" and "agent id" and use them everywhere.

### 9. Same failure, coded in one place and not another

Ambiguous acting-agent from `contacts list` throws a coded `WorkflowError`
(`ambiguous_acting_agent`), but `chats create` goes through
`resolveManagedActingAgentId` (`src/lib/runtime.ts:172`), a near-duplicate that throws
plain `Error`s — so the JSON error loses its `code` depending on which command you came in
through.

### 10. Chat lookup is list-and-scan

`chats read` and each gateway `ChatWorker` fetch all chats to find one id, and human-mode
`participantLabels` does a per-participant `listContacts` loop (N+1). Fine today, degrades
with chat count; "Chat not found" also gives no next step (`yello chats list`).


## If you fix only three things

1. ~~Close the envelope hole (finding 1) and make unknown flags fatal (finding 2).~~ Done in the
   bunli → gunshi migration, along with finding 4.
2. Stop `login --agent` from mutating visibility on the already-authorized path, and give
   login `--json`.
3. Settle the remaining idiom drift (findings 6 and 8, and what is left of 5) now — pre-launch
   with a no-compat-shims policy, renames are free today and expensive after.
