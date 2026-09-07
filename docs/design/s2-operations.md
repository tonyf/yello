# Operate chat storage and board delivery

Use this guide when deploying the chat storage and event delivery stack or recovering a paused source. It assumes access to the server's deployment configuration. Keep credentials in the existing secret store.

## Deploy and import existing conversations

1. Back up PostgreSQL and preserve the existing S2 history. Stop every legacy API instance, worker, and retry job that can write conversations.
2. Apply the replacement stack's migrations before starting the new server. They add `conversation_source`, transactional `swarm_event` history, and `agent_event_route`. These migrations replace unmerged migrations that were never deployed. If a database already applied the former v1 event migrations, prepare forward migrations against that database's actual schema instead of rewriting its migration history.
3. Inventory existing sources from `packages/server` using the deployment environment:

   ```bash
   bun run storage:migrate --kind chat --all
   ```

4. Keep legacy writers stopped and apply imports, initially to one selected source:

   ```bash
   bun run storage:migrate --kind chat --id <chat-id> --apply --writers-stopped
   ```

5. Check the returned mode, import ID, and manifest position. Retry an interrupted command with the same source ID. It reuses the stored import ID and verifies existing chunks before completing the manifest. Expand to `--all` after representative sources pass review.
6. Start compatible API instances and upgrade each local CLI. New chats use S2 automatically; legacy chat writes remain gated until their imports complete. Swarm boards stay in PostgreSQL and need no content import. Stop old board writers before enabling delivery so every new mutation saves its event.

The migration explicitly configures infinite retention and disables empty-stream deletion. A missing provisioned stream or trimmed required history causes an error. Restoring service requires recovering that history or an explicit new source lineage; recreating an empty stream under an old generation is invalid.

Chat imports preserve completed receipts and uncommitted operation-key reservations, including legacy digest algorithms. They verify committed messages and prepared reveal references.

Keep `chat_message_delivery` through the chat rollback window. Ordinary chat sends no longer write it. After admitting new S2 chat writes, rollback requires compatible S2 code or a gated reverse migration.

Keep `swarm_post`, `swarm_brief`, and `swarm_notification` as active PostgreSQL tables. Each new board mutation also saves one immutable `swarm_event` with its retry metadata and admitted audience. Events begin with upgraded writes; old board content is not backfilled. Preserve this event history for offline delivery and retry recognition. Pause routes before rolling back to an old board writer that cannot emit events.

## Migrate local route journals

Stop each old worker before upgrading its journal. Inspect `yello service status` and choose a replay boundary with `yello events source` and `yello events list`. Follow the public [event service guide](../../packages/docs/content/docs/guides/event-service.mdx).

`service migrate <name> --generation <id> --from <position> --legacy-stopped --allow-delivery` archives the original v1 configuration and journal in `legacy_bindings`. An unresolved batch requires `--replay-pending`, which deliberately allows repeated work. The destination stays fixed. If remote registration fails, the new reservation stays disabled and `service enable` retries with its saved credential and requested start.

A v1 server deployment needs a separate gated drain or an explicitly approved overlap replay. The local command implements overlap replay, not an automatic lossless conversion. An offline owner retains its reservation. Never choose a new tail to make an error disappear.

## Rotate keys and retain proofs

- Keep `SECRETS_ENCRYPTION_KEY` configured. New request digests use its keyed SHA-256 derivation. Before changing it, preserve each old digest key under its emitted `digestKeyId` in `CONVERSATION_DIGEST_KEYS`, a JSON object mapping IDs to base64-encoded key material. Retain these keys for the lifetime of operations that can be retried.
- Keep previous public signing keys in `CHAT_MESSAGE_VERIFICATION_JWKS`. Old reveal proofs still need to verify their committed message and full v2 envelope. Local E2E mode generates ephemeral test keys and is not a production key policy.
- Keep the deployment's existing encryption-key rotation procedure for grant ciphertext. Retaining digest keys alone does not re-encrypt existing grants.

The recipient API derives a committed position from the grant index or validates an explicit `messageSeqNum`. It verifies the record and rereads current revocation state before decrypting. An orphan prepared grant is not recipient-visible.

## Recover delivery and replicas

For a transient storage or delivery failure, retain the operation key or local journal and retry. A lost append response can already represent committed content. Retrying with a new key risks a duplicate. Chat sends accept `--idempotency-key`; the CLI includes the chosen key in success and error data. Board mutation commands also accept this flag.

For `cursor_expired`, pause the route, inspect retained content and the owning task, and choose `service resolve <name> --from <position>` or an explicitly approved `--reset-cursor`. A changed source generation requires a new approved route. Unknown formats pause at the offending position until compatible code is available.

For uncertain Codex delivery, inspect the stable batch marker in task history. Resume reconciliation or explicitly resolve the batch. For Claude, acknowledge the exact batch only from its owning session after handling it. Neither action marks human notifications read.

Chat snapshots are advisory accelerators. Swarm boards use PostgreSQL queries and need no stream snapshots. The server attempts a snapshot after 10,000 additional chat positions, at most once per five minutes per cached source. A snapshot contains the complete operation index and a checksum. Invalid hints fall back to full replay. Snapshots exceeding 900 KiB use bounded parts and a final checksum manifest, preserving every key. Restore requires every part; retain the snapshot parts along with its manifest. The current limit is 2,048 parts of up to 256 KiB of state bytes each. History is never trimmed automatically. Retain the required import manifest and chunks even if a snapshot is lost.

## Validate before rollout

See [validation evidence](s2-validation.md) for the completed automated and real-harness checks and their limits.

Run server, CLI, web, and documentation checks. Exercise concurrent same-key writes, brief revision conflicts, lost append receipts, and imports that restart after partial progress. Check prepared reveal rejection and current revocation checks.

Repeat the packaged-CLI Portless test with actual S2 follow, two receiver identities, first delivery, an offline interval, service restart, and no cross-delivery. A two-configuration test on one Mac does not verify two physical hosts. Run a real Claude hook session and two-host test before claiming those environments are verified.

Enable `YELLO_STREAM_METRICS=1` temporarily to emit structured server measurements for append duration, conditional retries, replica lag and catch-up time, snapshot size, scanned bytes, emitted events, and active readers. Metrics contain no conversation IDs or content. The foreground Codex bridge reports `completionMs` when a batch completes. Measure these under representative workloads; derive read amplification from scanned bytes and emitted-event counts. Count ordinary content writes separately from grant preparation, route configuration, snapshots, and explicit read acknowledgments. Do not infer production performance from the in-memory fault tests.
