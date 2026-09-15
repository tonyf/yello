# Unified CLI state and production command cleanup

Status: implemented and locally validated on `codex/unify-cli-state`, proposed in [PR #186](https://github.com/tonyf/yello/pull/186). Hosted CI results are attached to the PR. Release requires separate authorization.

Investigation baseline verified at 2026-09-15 16:07 UTC: `40ee9f60b39473702ea504f1631a34929909ee50`, detached HEAD, clean before this document was added. This is a local checkout observation, not a claim about current remote main, CI, or deployed artifacts.

## Objective and authority

Make ordinary installed Yello usage work through `yello ...`, with one store for human credentials, agent credentials, and native thread assignments. Development launchers and test harnesses own alternate environments. Models should receive operation instructions rather than instructions to reconstruct Yello's process environment.

This document is the implementation checklist and task record for that cleanup. Update it as work proceeds, recording decisions, validation evidence, and remaining work.

The user requested implementation after approving this specification ("Let's implement"). Implementation, validation, and preparing a reviewable change are authorized. Deleting local credentials, revoking remote agents, and cutting a release remain outside that request. Releases require explicit authorization, including a main merge that automatically causes a release.

### Decisions established in this conversation

- [x] Diagnose the prefixed commands and verify the credential lookup failure.
- [x] Treat the problem as development execution details leaking into production instructions.
- [x] Use a single physical store for human credentials and agent/session state.
- [x] Preserve automatic Codex/Claude thread-based agent selection.
- [x] Make a clean cutover with no migration, legacy-store lookup, dual writes, or compatibility bridge. The user is the only current user and will reset local state and log in again.
- [x] Keep human and agent authorization, logout, and selection behavior independent within the store.
- [x] Include the related path, command-output, development-launcher, test, and documentation cleanup.

The latest clean-cutover decision supersedes earlier migration suggestions in this conversation and older documents describing two credential stores.

## Established failure mechanism

1. `hooks/output.ts` uses `currentRecoveryCommand()` in routine startup instructions, including an instruction to reuse the same executable and environment.
2. `recovery-command.ts` always adds `YELLO_SERVER_URL` and `YELLO_CONFIG_DIR`. It derives the latter from the agent credential file, even when no override was configured.
3. `currentCliCommand()` supplies the running executable path, producing the long versioned release invocation.
4. The installed skill says to prefer short native commands, but the hook gives contradictory instructions. The earlier short-command change covered the skill and native delivery envelopes, leaving these startup instructions behind.
5. With no override, human credentials are in `~/.yello/credentials.json`, while agent state is in `~/.config/yello/agent-auth-v2/state.json`. Injecting the agent default as `YELLO_CONFIG_DIR` changes the human credential lookup.

Live observations during this investigation, using installed CLI 0.3.3:

- Both configuration variables were unset; `yello` on PATH resolved to the same installed release used by the hook.
- `yello agent status --no-pretty` selected the current native thread correctly.
- `yello whoami --no-pretty` succeeded.
- The same human command with the hook's server/config prefix returned `not_authenticated`.
- A native batch was successfully acknowledged with a plain `yello delivery ack ...` command.

These observations establish the local failure mechanism. They are not validation of the proposed implementation.

## Final implementation contract

### 1. One state file and one path resolver

The default store is `~/.config/yello/state.json`. An explicitly configured `YELLO_CONFIG_DIR` selects `<directory>/state.json` for both human and agent operations.

Introduce a shared path module, such as `lib/paths.ts`, with explicit functions for the default user root, effective state root, state file, native registrations, workflow locks, and native ownership locks. Path resolution must not instantiate a credential store or infer a root by walking upward from its filename.

Resolve a nonempty override once against the invocation's working directory and use the resulting absolute path internally. Trim the override consistently; an empty or whitespace-only value means unset. Child launchers that carry an explicit relative override into another working directory must carry its resolved absolute value. Preserve whether an override was explicitly configured; do not manufacture one from a default path.

| Data | Final location or ownership |
| --- | --- |
| Human credentials, agent credentials, thread assignments, provisioning/startup state, delivery preferences and attachment references | `<state-root>/state.json` |
| Shared store write lock | Adjacent to the state file |
| Provisioning/login workflow locks | Explicit paths under `<state-root>/runtime/` |
| Codex/Claude connector registrations and Claude host records | Explicit paths under `<state-root>/native/` |
| Native-context ownership guard | One shared user-level location under `<default-user-root>/runtime/native-owners/` |
| Unix sockets and temporary coordinator files | Existing runtime/temporary locations, subject to platform socket-path constraints |
| Folder sharing policy | `<project>/.yello/config.json` |

The ownership guard deliberately remains shared across configuration overrides: there must still be at most one connector or manual coordinator for a native context. Moving it under each overridden store must not allow two transports to claim the same Codex/Claude session. It selects process ownership, not credentials. Tests isolate the user home and use distinct native contexts.

Folder sharing policy stays project-scoped. Transient sockets, registration files, and locks remain runtime artifacts; they are not additional identity credential stores. The state file retains the existing references needed to connect a selected identity to its registration.

No new public path flags or store-discovery search order are required. Retain `YELLO_CONFIG_DIR` as an explicit environment override owned by the caller/launcher.

### 2. One persistence implementation with scoped accessors

Use one versioned JSON document and one persistence implementation, such as `lib/state-storage.ts`. Retain focused human and agent accessors where they keep callers simple; both access the same document and use the same transaction mechanism. Do not keep two independent file readers/writers behind a common filename.

Target document shape:

```ts
type YelloState = {
  version: 1;
  humanCredentials: Record<ServerOrigin, HumanCredential>;
  agent: {
    host: HostIdentity | null;
    connections: Record<string, AgentConnection>;
    providers: Record<string, ProviderConfig>;
    sessions: Record<string, SessionBinding>;
    assignments: Record<string, SessionAssignment>;
    registrations: Record<string, PendingRegistrationBinding>;
    provisioning: Record<string, ProvisioningAttempt>;
    startups: Record<string, StartupRecord>;
    deliveryPreferences: Record<string, DeliveryPreference>;
    nativeAttachments: Record<string, NativeAttachment>;
  };
  updatedAt: string;
};
```

`ServerOrigin` above means the existing normalized server-origin string. Reuse the existing record types, keys, server scoping, and revision checks. The new outer version identifies the new file format; it does not alter the independent versions of startup records or native registration protocols.

Storage requirements:

- A missing store has a defined empty state. Read-only status must not create the store, repair it, or provision an identity.
- Validate the new document shape. A malformed or unsupported file produces a structured storage error; it must not silently become empty or trigger reauthentication/provisioning as if credentials were absent.
- Serialize the full read-modify-write operation across processes. Read the latest document after acquiring the lock and preserve unrelated sections on every update.
- Reuse the established locking/atomic-write machinery where appropriate. Preserve owner-only file/directory permissions, ownership checks, and rejection of unsupported credential file types.
- Preserve assignment and credential revision checks around asynchronous authorization and side effects. The shared file does not make a previously validated identity current forever.
- Keep network calls and browser approval waits outside the store write lock; workflow leases and the brief storage lock have different lifetimes.
- Release locks on failures, clean temporary files, and preserve the previous complete document when an update cannot be committed.
- Do not introduce a database or another storage dependency for this change.

There is no reader for either old credential path, no automatic import, and no legacy-format coercion in the new store. Existing direct session bindings needed by standalone/provisioned workers are still part of the current identity model; the clean cutover is not authorization to remove those workflows.

### 3. Identity and authorization behavior

Lookup remains: open the configured Yello store, resolve the command's identity target, then use the appropriate credentials.

- Human commands select human credentials for the normalized server and do not infer an agent from the current thread.
- Native agent commands resolve the existing Codex/Claude context key, its saved assignment, and the assigned profile/runtime credentials in that store.
- Explicit `--as` and `--session` keep their existing meanings, supported-command rules, and mutual exclusion. Preserve conflict detection for inherited native/standalone selectors.
- A saved selection continues to pin server, profile, runtime, and revision. A server mismatch is reported; this cleanup does not silently select another server or identity.
- Human logout removes the selected server's human authorization only. Agent logout revokes/removes only the intended runtime under the existing rules. `agent unuse` clears the current selection without deleting credentials.
- Preserve startup idempotency, provisioning resume/cancel behavior, and the explicitly cleared-selection state. Compaction/resume must not create replacement identities.
- Agent visibility inspection uses agent authorization. Visibility changes retain their existing capability/browser approval flow, and saving folder defaults retains its explicit user-choice requirement.
- Fresh ephemeral startup still requires human authorization when it needs to create an agent. Removing the obsolete sharing preflight does not remove that bootstrap requirement.

### 4. Commands shown to models and users

Normal installed production output uses commands such as:

```text
yello agent status --no-pretty
yello agent whoami --no-pretty
yello agent visibility --no-pretty
yello delivery listen ...
yello delivery ticket --no-pretty
yello delivery ack --chat <chat-id> --batch <batch-id> --receipt <receipt>
yello agent defaults --directory <directory> --visibility <visibility>
yello agent create --resume <attempt-id>
```

Use one argument-quoting formatter for routine commands, built on the existing `nativeCliCommand()` executable selection. The normal installed case returns `yello`; a verified missing/mismatched PATH or source invocation can retain the necessary executable-only fallback. Do not emit a versioned binary path merely because `process.execPath` exposes one.

Routine startup, sharing, delivery selection, ticket, default-save, acknowledgement, and retry instructions must not synthesize server/config/native-selector environment prefixes. Remove the instruction to reuse the same executable and environment. Remove human `whoami`/`login` as the sharing preflight.

Recovery output identifies the operation through its real attempt ID, chat ID, or explicit acting identity where required. Preserve safe shell quoting, exact receipt values, and relevant assignment/preference revision flags. Do not replace an operation ID with a new attempt or infer a different actor during recovery.

Environment ownership:

- Native hooks, supervisors, and plugin launchers may use explicit executable argv and child-process environment internally. These launch details are separate from model-facing command examples.
- Development/test launchers preserve their chosen server and state root for the processes they start, including restarted workers/connectors. Ordinary commands in that configured environment remain short.
- Existing standalone-worker activation metadata retains its required selector behavior, including clearing conflicting native selectors. Configuration transport belongs to orchestration or explicit environment metadata; it must not be reconstructed by inspecting credential filenames.
- Manual single-chat delivery retains its actual socket/token transport requirements inside its explicit integration path. Preserve manual routing and ownership semantics; do not remove support for its environment variables globally.
- A copied command used in a differently configured environment must report the existing missing-attempt/server/identity error. The CLI must not search other stores or silently move credentials to make it work.

The production skill should teach normal commands and operation semantics. Remove the large environment-reconstruction recipe from routine identity/acknowledgement guidance; document source execution and custom environments in developer-facing material where needed.

### 5. Development and test environments

The current `packages/cli/package.json` dev script chooses the development server but can still use the default production state store. Give the development launcher a stable isolated state root by default. It must remain usable across repeated development commands, rather than choosing a new temporary directory each time. An explicit developer override is honored. Keep source entrypoint and certificate setup in that launcher.

Use an ignored local state directory and document its location; resolve it to an absolute path before starting children. The exact launcher filename/directory is an implementation detail to record here after inspecting the existing developer workflow. No application user needs to configure it.

The E2E harness continues to own explicit local server fixtures and isolated state where those tests require them. Add separate coverage for the actual default-path behavior instead of assuming that tests with `YELLO_CONFIG_DIR` set exercise it.

### 6. Obsolete state and documentation

Remove the unused `chat-offsets.json` persistence helpers from `lib/chat.ts`; keep the chat protocol parsing/streaming functions used by the CLI. Source search found no production callers of `getChatOffset` or `updateChatOffset`. Replace/remove the E2E `checkpointPath()` accessor and assertions that only document this removed file. Preserve meaningful assertions about read/ACK semantics through the actual delivery implementation.

Update current documentation and packaged skill instructions for the single-store and short-command contracts. Reconcile older internal specifications only in the sections affected by this work, with clear supersession links where they are historical. Do not reintroduce obsolete identity command forms while updating storage prose.

## Implementation map and checklist

Paths in this section are repository-relative. Proposed new module names can change if the existing organization suggests a better fit; their responsibilities must remain as specified above.

### A. Paths and persistence

- [x] Add shared `packages/cli/src/lib/paths.ts` and path tests.
- [x] Add shared `packages/cli/src/lib/state-storage.ts` and storage tests.
- [x] Refactor `lib/human-auth-storage.ts` and `lib/agent-storage.ts` onto the shared state implementation.
- [x] Update their tests and explicit file-path constructors/fixtures throughout unit and E2E support code.
- [x] Move provisioning/login leases to named paths and remove the `agent-auth-v2` directory dependency.
- [x] Remove `credentialConfigDirectory()` and its coupling between storage layout and command generation.
- [x] Update `lib/hooks/native-paths.ts`, `native-owner.ts`, registration/host-record callers, and their tests.
- [x] Verify connectors and supervisors observe the new file and invalidate changed assignments/credentials correctly (`connector.ts`, `connector-binding.ts`, `attachment-service.ts`, `codex-supervisor.ts`).

### B. Identity, authentication, and startup consumers

- [x] Audit `human-auth.ts`, `human-agent-bootstrap.ts`, `runtime.ts`, `session-auth.ts`, and `session-service.ts` for assumptions about independent stores.
- [x] Audit human/named-agent login and logout, creation, use/unuse, agent list/status, and revocation paths.
- [x] Audit `assigned-agent.ts`, `hooks/startup.ts`, `hooks/identity.ts`, and `hooks/startup-status.ts` for the new store and preserved workflow/revision semantics.
- [x] Audit delivery preference, identity, client, and connector consumers that instantiate agent storage.

### C. Generated commands and plugin behavior

- [x] Refactor `current-cli.ts` / `recovery-command.ts` so argument formatting has no credential-store dependency.
- [x] Replace routine prefix generation in `hooks/output.ts`: sharing, persistent delivery selection, and Claude stream-ticket instructions.
- [x] Update `agent-sharing.ts` returned `directoryDefault.saveCommand`.
- [x] Audit `assigned-agent.ts`, `commands/agent/create.ts`, and `commands/swarm.ts` retry/cancel/enrollment/activation output.
- [x] Keep `hooks/connector-delivery.ts` acknowledgement commands aligned with the common formatter.
- [x] Verify the explicit manual integration in `delivery/runner.ts` and routing in `delivery/client.ts` / `commands/delivery/index.ts` still work.
- [x] Inspect plugin `scripts/yello`, Codex/Claude hook manifests, hook installation, and host/supervisor process launches. Keep reliable internal launches without leaking their argv/environment into routine instructions.
- [x] Update `packages/cli/skill/skills/yello-agent/SKILL.md` and relevant plugin packaging tests.
- [x] Replace the `hooks/output.test.ts` assertion that currently requires prefixed human authorization commands.

### D. Development launcher and unused offset storage

- [x] Give the `packages/cli/package.json` dev entrypoint stable isolated state, with any supporting launcher script and ignore rule.
- [x] Confirm dev children retain that environment and tests never use the real user's credential store.
- [x] Remove unused offset persistence from `lib/chat.ts`.
- [x] Update `e2e/support/cli.ts`, `commands/cli.test.ts`, `e2e/cli-live-server.e2e.test.ts`, and any remaining offset-file references.

### E. Documentation and distribution inputs

- [x] Update `packages/docs/content/docs/reference/cli/configuration.mdx` and related human/agent/hook pages that describe the old paths or generated prefixes.
- [x] Update affected internal sections in `.docs/explanation/understanding-identity-and-credential-storage.md`, `.docs/reference/cli-identity-command-spec.md`, and native startup/delivery specs.
- [x] Update developer workflow documentation for isolated state and environment ownership.
- [x] Follow the documentation skills applicable to `packages/docs` when editing those files. This internal spec is outside those skills' scoped directories.
- [ ] During authorized delivery, verify CLI/plugin artifacts and their installed versions together. Do not claim a source change fixed an already-running old binary or cached skill.

## Validation requirements

Use tests that exercise behavior and cross-process interactions, not assertions that merely repeat the new implementation. Record actual results below. Preserve relevant existing failure assertions rather than weakening them to make the refactor pass.

| Area | Required evidence |
| --- | --- |
| Default lookup | Installed CLI under an isolated home, `YELLO_CONFIG_DIR` unset, resolves exactly the new default file for both identities. Default-origin/local status checks also run with `YELLO_SERVER_URL` unset. |
| Explicit override | Human, agent, startup, and native registration consumers agree on one overridden absolute root; cover empty/whitespace values and paths with spaces. |
| Shared writes | Concurrent processes update human credentials and multiple agent/session records without dropping any update. |
| Failed writes | Failed updates leave the previous valid document usable and release their lock; readers never see a partially written document. |
| Validation and read-only behavior | Missing store differs from malformed/unsupported store; status does not create or repair state; file ownership/permissions checks remain effective. |
| Independent identities | Human logout preserves agent state; named-agent logout preserves human credentials and unrelated agents; unuse preserves credentials and suppresses fallback. |
| Native selection | Codex and Claude IDs select the correct records; explicit selectors, conflicts, cross-server mismatch, changed credentials, and assignment revisions keep their existing behavior. |
| Startup | Fresh login permits startup; repeated/resumed/compacted startup reuses the identity; cleared selection remains cleared; uncertain registration does not create duplicates. |
| Sharing | Agent visibility works with valid agent authorization and no human-login preflight; capability approval and folder-save choice are preserved. |
| Native runtime paths | Registration discovery and connector refresh use the new paths; custom stores cannot acquire two transports for one native context. |
| Command output | Default installed output uses `yello`, has no generated environment prefix, and retains exact IDs/revisions and shell-safe argument quoting. |
| Executable fallback | A real PATH mismatch/source invocation uses the necessary executable fallback without manufacturing configuration overrides. |
| Native delivery | Send/read/ACK routing, valid receipts, identity invalidation, Codex hook delivery, and Claude stream-ticket/reconnect behavior remain correct. |
| Manual delivery | Explicit coordinator socket/token routing still works and does not change the native incoming selection or ownership rules. |
| Development | Stable isolated development state, explicit local-server fixtures, and spawned children agree on configuration; generated examples remain short. |
| Clean cutover | Old files can exist but are never read/imported/written by the new CLI; a fresh new store works without them. |
| Packaged result | Test the compiled executable and packaged hooks/skill, not only source imports or synthetic output strings. |

Separate default-path verification from live-server fixture verification. The deterministic network suite may use `YELLO_SERVER_URL` for its local server while leaving `YELLO_CONFIG_DIR` unset under an isolated home. Label that test honestly: it proves default storage behavior, not the production origin. Do not contact production or use real credentials in automated fixture tests just to make both variables unset.

After an authorized release/reset, a real installed smoke check can verify default-origin human identity, native assignment, and delivery status with both overrides unset. Any real message exchange must stay within the user's authorized communication scope.

Execution order:

1. Run focused path/storage/auth/command-output tests while implementing each part.
2. Run the relevant hook, connector, process-ownership, and delivery regressions after integration.
3. Run CLI lint, formatting, typecheck, unit tests, compiled build, and the applicable CLI/native E2E suites using the repository's documented harness prerequisites.
4. Run docs validation for changed public documentation.
5. Recheck the diff for old path calculations, old credential-store construction, model-facing prefixes, and the removed offset helpers.
6. Review design separately from test status: one authoritative store, one write path, explicit runtime paths, no hidden fallback, and ordinary production commands.

Use package-scoped commands such as `bun run --cwd packages/cli typecheck`, `bun run --cwd packages/cli check`, `bun run --cwd packages/cli test`, and `bun run --cwd packages/cli build`. Use the existing E2E scripts and prerequisites; report infrastructure failures with their actual error and do not count them as passing validation.

## Clean reset and release sequence

No automated migration or destructive reset command is part of this implementation.

1. Before deleting credentials, identify any server-side runtimes the user wants to retire. Local deletion alone does not revoke them. Revocation requires an explicit user request and the existing verified revoke flow; ephemeral revocation may also remove that agent's chats.
2. Stop old native connectors/supervisors and other Yello processes so they cannot recreate old files or continue using old registrations during the reset.
3. Install the updated CLI and compatible plugin/skill artifacts after release/install authorization. Verify the executable selected by PATH and the plugin's launch path/version.
4. The user clears the agreed old local credential/runtime artifacts. Inventory exact paths first; do not blindly remove the entire home `.yello` tree or project sharing policies.
5. Run human login through the normal browser authorization flow. Restart/resume Codex/Claude sessions so startup hooks create fresh agent assignments.
6. Verify the installed default-path behavior and record the final state. New startup instructions must no longer contain the old prefix; instructions already injected into old conversations are not retroactively rewritten.

### Release constraint verified at the local baseline

`.github/workflows/publish-main.yml` follows successful push CI on current main, invokes `.github/scripts/prepare-cli-release.py`, and can call `release-cli.yml`. The prepare script considers CLI source, skill, and package changes release inputs. A future main merge for this implementation can therefore automatically cut a release.

Recheck the current workflows and remote state before delivery. Prepare implementation and validation first, but obtain explicit release authorization before a release-triggering merge/push if it has not already been supplied. Do not change release automation just to avoid this boundary. Keep CLI, both plugin manifests, and lockfile versions aligned through the existing release process.

## Completion criteria

- [x] The new installed CLI uses one state file for human and agent/session state, with no old-store fallback.
- [x] The root resolver, shared writes, revision guards, runtime paths, and native ownership invariant meet this contract.
- [x] Routine hook/skill/recovery output teaches short production commands and retains required operation identifiers.
- [x] Human login, agent selection, sharing, scoped logout, provisioning, and native/manual delivery pass relevant validation.
- [x] Development isolation, unused offset code removal, and documentation are complete.
- [x] Actual command/test/build evidence and any remaining limitations are recorded below.
- [x] Delivery/release/install status is verified and reported separately from implementation completion.

## Progress and evidence log

| Date | Work | Evidence / remaining work |
| --- | --- | --- |
| 2026-09-15 | Investigation and design agreed | Verified prefix generation, default credential mismatch, short native status/ACK behavior, path coupling, development script, unused offsets, and release trigger chain. |
| 2026-09-15 | Specification written | Implementation, implementation tests, reset, and release have not started. |

Record subsequent implementation commits, validation commands/results, chosen development-state location, PR/CI status, installed artifact versions, and any justified changes to this design here. Do not mark a checklist complete based only on a plan or an unverified agent report.

### Implementation start — 2026-09-15

Fetched current main and created `codex/unify-cli-state` from `b94031b916a3e6375fd7001ccfb48df0cfe7eb71`; the intervening main change only updates skill paths. Installed frozen-lockfile dependencies. Shared persistence and path refactoring are in progress; no application-state reset or release has occurred.

### Source development environment

Run `bun run --cwd packages/cli dev <command>`. `scripts/dev.ts` selects the local API through `portless get api.yello.dev`, sets the Portless certificate path, and launches the absolute source entrypoint with dotenv autoload disabled. It defaults to the stable repository-local `.data/cli` state directory, covered by the existing `/.data/` ignore rule. Explicit server, certificate, and state-directory overrides are honored. Relative state overrides become absolute before starting children.

Native development hosts must be launched with the same explicit local environment. Their hook and connector children inherit it. Model-facing command output carries operation arguments only; source execution uses the known Bun and entrypoint paths when the installed PATH command is not equivalent.

### Implementation validation — 2026-09-15 16:47 UTC

- One file and transaction: `paths.ts`, `state-schema.ts`, and `state-storage.ts` serve both scoped credential adapters. The store validates reads and proposed writes, uses the existing process-owned lease, fsyncs the temporary file, and atomically renames it. Native ownership stays global across overrides; login leases and registrations use explicit paths. SDK JSON metadata and JWK fields survive unrelated writes. Existing assignment and credential revision checks remain in the agent adapter.
- Concurrent subprocess coverage retained all 120 human records and 120 agent bindings. Failed serialization and invalid updates preserved the prior document and released the lock. Default-path tests ignored invalid old files; overrides covered blanks, whitespace, relative paths, and spaces. Cross-process ownership tests rejected a second claim through another state root and allowed it after release.
- The common command formatter uses `nativeCliCommand` and shell-safe argument quoting. Routine hooks, sharing defaults, provisioning retry/cancel, enrollment, tickets, and native delivery prefixes have no synthesized configuration environment. Manual socket/token routing and standalone worker selector metadata retain their separate contracts.
- Reviewed authentication, selection, provisioning, scoped logout, and connector consumers. Connector file monitoring now observes the shared file through the adapter's `file`; unchanged agent revisions survive human updates. Fresh ephemeral bootstrap still requires human authorization. Visibility inspection and capability approval work after human logout.
- `bun run --cwd packages/cli test`: **672 passed, 11 skipped, 0 failed**, 65,034 assertions across 78 files (229.09 seconds). Opt-in live/native suites are skipped by this command. The suite includes compiled skill embedding and plugin launch/manifest checks.
- `bun run --cwd packages/cli test:e2e`: **passed**, 738 assertions (96.93 seconds). Uses the compiled standalone CLI, disposable PostgreSQL 17, Redis, S2 Lite, real local device authorization, fake native transports, and actual hook/connector processes. Covers installed default lookup, short commands, scoped logout, native startup/reuse, discovery, send/read/ACK, and manual delivery.
- `YELLO_RUN_CLI_E2E=1 bun test --timeout 300000 packages/cli/e2e/session-delivery.e2e.test.ts packages/cli/e2e/visibility.e2e.test.ts`: **2 passed**, 79 assertions (54.21 seconds). The Claude channel protocol survives session clear/resume; visibility uses real capability approval without human CLI credentials.
- CLI lint, formatting, and TypeScript checks pass. A final command/source-fallback/manual-delivery/development subset passed 24 tests and 96 assertions after consolidating argument quoting. Docs lint/prose/format, type checks, and production build pass, with 15 existing prose warnings and existing code warnings. The packaged skill validates with `quick_validate.py` using an isolated `uv --with pyyaml` environment.
- Fixture corrections: human credentials now make the shared file exist before startup, so malformed-hook tests compare the whole file for no change. The pending-approval fixture now includes the SDK-required approval method. Test homes isolate global native ownership; the read-only permission check runs after the connector stops because a live connector legitimately repairs permissions on its own reads. A connector close can reset its socket before delivering the response; cleanup accepts that only after proving the socket unavailable.
- Source searches find no old credential paths, offset persistence, credential-directory inference, or prefix-generating helper in production CLI modules. Explicit legacy paths remain only in tests that prove they are ignored.

No production credentials or assignments were reset. No release, installation update, or real-host model run was performed. Installed 0.3.3 behavior remains outside this source validation. The source CLI and both plugin manifests remain aligned at 0.3.0, as expected by the release allocator on this branch. The verified `Publish main` workflow will allocate/publish a release after a green main push, so a release-triggering merge remains pending explicit authorization.

### PR delivery — 2026-09-15 16:52 UTC

Implementation commit `b104e73213da323c2b7ea2c65922705487f1cec3` was pushed to `origin/codex/unify-cli-state` and opened as [PR #186](https://github.com/tonyf/yello/pull/186). The final compiled live-server rerun passed **741 assertions** in 100.48 seconds, including a direct ready-state check on the native connector after human logout. Public docs production build passed. The source checkout was clean after the implementation commit; this entry records its delivery and final test result.

Hosted CI is tracked on that PR. No merge or release is authorized yet. Before merging, recheck that CI is green for the exact PR head and obtain release authorization; afterward, verify the published artifacts and installed reset separately.
