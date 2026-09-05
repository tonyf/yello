# Run the chat store with S2 Lite

Yello stores chat messages and data-sharing events in S2 Lite. The web app and CLI
read through the Yello API. They don't receive bucket credentials or connect to
Lite directly.

Production uses one Lite service and a dedicated Railway bucket per environment.
The bucket stores SlateDB data, including the write-ahead log. An acknowledged
append has reached object storage. A container filesystem or Railway volume isn't
the source of truth.

## Start local object storage

From the repository root, run:

```sh
bun install --frozen-lockfile
bun run dev:s2
```

This starts MinIO, creates the `yello-streams` bucket, and starts Lite at
`http://127.0.0.1:8080`. MinIO keeps data in the Compose `miniodata` volume.
The existing `yello` bucket remains available for application uploads.

For a server running on your host, set:

```dotenv
S2_BASIN=yello-chats
S2_BASIN_ENDPOINT=http://127.0.0.1:8080
```

These are the development defaults. No `S2_ACCESS_TOKEN` is needed. The Compose
server already uses `http://s2-lite:8080` on its internal network.

Stop the services with `docker compose stop`. `docker compose down` also preserves
the named volumes. Adding `--volumes` deletes local data, including chat history.

## Run without Docker

Install the [S2 CLI 0.42.7 release](https://github.com/s2-streamstore/s2/releases/tag/s2-cli-v0.42.7)
for your platform and put `s2` on your PATH. Then run:

```sh
bun run --cwd packages/s2-lite dev
```

This stores data under `.data/s2-lite/db` in the current worktree and reapplies the
basin configuration at startup. Set `S2LITE_BIN` for a different executable path,
`S2LITE_DATA_DIR` for another local data directory, or `PORT` for another port.
This native development server is unauthenticated and listens on all host
interfaces. Use the loopback-published Docker service on a shared network.

For Portless, run `portless run --name s2.yello.dev` from `packages/s2-lite` and set
the server's `S2_BASIN_ENDPOINT=http://s2.yello.dev.localhost`. The server resolves
the current worktree's Portless route to the local listener. Use `http` for this
direct backend connection.

## Configure Railway

1. Create a dedicated bucket in the same region as the Yello server. Use separate
   bucket instances and credentials for staging and production. Don't put stream
   objects in the avatar bucket.
2. Create an empty service named `s2-lite`. Apply the checked-in service settings
   with the command below, using the project, environment, and service IDs from
   Railway. It updates only that service and can trigger a redeploy. Wait for any
   deployment to finish before uploading a new version.

   ```sh
   bun packages/s2-lite/railway.ts configure PROJECT_ID ENVIRONMENT_ID SERVICE_ID
   ```

   Railway no longer accepts new TOML configuration attachments. The command uses
   its environment patch API with `packages/s2-lite/railway-service.json`. See
   [Railway configuration migration](https://docs.railway.com/infrastructure-as-code#migrating-from-config-as-code).
3. Set the following service variables. Replace `chat-streams` with the bucket's
   Railway resource name in the reference expressions.

| Lite variable | Value |
| --- | --- |
| `S2LITE_BUCKET` | `${{chat-streams.BUCKET}}` |
| `AWS_ACCESS_KEY_ID` | `${{chat-streams.ACCESS_KEY_ID}}` |
| `AWS_SECRET_ACCESS_KEY` | `${{chat-streams.SECRET_ACCESS_KEY}}` |
| `AWS_ENDPOINT_URL_S3` | `${{chat-streams.ENDPOINT}}` |
| `AWS_REGION` | `${{chat-streams.REGION}}` |
| `AWS_VIRTUAL_HOSTED_STYLE_REQUEST` | `true` for a new Railway bucket; follow its Credentials tab |
| `S2_BASIN` | `yello-chats`, or the environment's chosen basin name |
| `S2LITE_PATH` | `yello` |
| `PORT` | `8080` |

The wrapper converts Railway's base endpoint into the bucket-qualified hostname
required by Lite's Rust S3 client. It also accepts an already qualified hostname.
For an older path-style bucket, set `AWS_VIRTUAL_HOSTED_STYLE_REQUEST=false` and use
the base endpoint. Missing bucket configuration stops startup; it never selects
in-memory storage.

4. Upload Lite with the command below. It uploads only the Dockerfile, startup
   script, and basin defaults, so the application’s root Railway configuration
   cannot override the Lite service.

   ```sh
   bun packages/s2-lite/railway.ts deploy PROJECT_ID ENVIRONMENT_ID SERVICE_ID
   ```

   Wait for `/health` to succeed. Keep one replica, disable sleeping,
   and keep the service private. Don't add a public domain or TCP proxy: Lite
   doesn't validate bearer tokens, and its management API can delete streams.

   This Lite build listens on IPv4. Use a Railway environment with private IPv4
   networking; legacy IPv6-only environments need a private IPv6-to-IPv4 proxy or
   a new environment. See [Railway private DNS](https://docs.railway.com/networking/domains/working-with-domains#private-domains).
5. Deploy the Yello server version that proxies all chat reads through its API.
   Set these variables on every service that reads or writes chat streams:

| Yello variable | Value |
| --- | --- |
| `S2_BASIN` | The same basin name as Lite |
| `S2_BASIN_ENDPOINT` | `http://${{s2-lite.RAILWAY_PRIVATE_DOMAIN}}:8080` |

`S2_ACCESS_TOKEN` is optional and can be removed after cutover. Production requires
an explicit basin and endpoint; it won't fall back to hosted S2. `/api/ready`
checks both Postgres and the configured chat basin.

The existing `AWS_*` variables on the Yello server still belong to its upload
bucket. Don't replace them with the stream bucket's credentials.

Older Yello releases that issue S2 tokens for direct client reads aren't compatible
with private Lite. Update the application before switching those releases.

## Basin defaults

[`packages/s2-lite/init.json`](../packages/s2-lite/init.json) is shared by Docker,
native development, and CLI end-to-end tests. It configures:

- Automatic stream creation on append and read.
- Infinite retention, so the upstream seven-day default can't remove chat history.
- Required client timestamps, including timestamps later than arrival time.
- No automatic deletion of empty streams.

The init file creates or reconfigures the basin on every startup. Basin default
changes apply to newly created streams. Reconfigure existing streams separately
when intentionally changing their retention or timestamp policy. Keep the bucket
and `S2LITE_PATH` stable across deployments; changing either selects a different
database.

## Cut over from hosted S2

Inventory the hosted basin before changing endpoints. For a new or empty basin:

1. Pause chat writers, including any background services using the same basin.
2. Confirm that the source basin still has no streams.
3. Deploy the new application configuration and check `/api/ready`.
4. Send a message, read its history, follow the stream, and restart Lite. Confirm
   that the message and its sequence number survive.
5. Resume chat writers.

If streams already contain records, copy and verify their names, bodies, headers,
timestamps, sequence numbers, and tail positions before switching. Postgres keeps
read cursors and append receipts that refer to those positions. Replaying a trimmed
stream from sequence zero would invalidate them. This repository doesn't include a
general migration tool for trimmed streams; don't use an empty-basin cutover in
that case.

Before new writes reach Lite, rollback consists of restoring the hosted endpoint,
basin, and token. After new writes reach Lite, reconcile them before switching back.
Keep the hosted basin until the cutover has been verified.

## Upgrade and monitor

The Dockerfile pins S2 CLI/Lite 0.42.7 by digest. CI uses the matching native CLI.
Update both pins together and run the storage and CLI tests before an upgrade.

Lite supports one writer per database. A replacement instance fences the previous
writer and waits for the fencing interval before serving requests. Railway's
configuration uses one replica and zero additional deployment overlap, with a
15-second drain window. Zero overlap isn't a stop-before-start guarantee. Expect
a brief interruption during upgrades; don't scale replicas or regions against the
same bucket prefix. Use a controlled stop/start when a clean handoff is required.

Monitor `/health`, `/metrics`, process restarts, memory, CPU, append latency, and
storage/egress usage. Railway's deployment health check isn't a continuous uptime
monitor. Keep health and metrics endpoints on the private network.

Railway bucket API calls and bucket egress are free. Lite uploads, including
compaction writes, incur service egress. Yello's delivery to external clients also
incurs service egress. Set spending alerts; a hard usage limit can interrupt chat
storage. See [Railway bucket billing](https://docs.railway.com/storage-buckets/billing).

## Back up and restore

Railway buckets don't provide automatic snapshots or object versioning. Before a
storage-format upgrade or maintenance:

1. Pause Yello writers and stop Lite so compaction and garbage collection stop too.
2. Back up Postgres and copy the complete stream database prefix to a separate
   backup bucket. Include manifests, WAL objects, and data objects.
3. Resume Lite and Yello after the copy finishes.
4. Verify restoration in an isolated environment using a copied bucket and the
   matching Postgres backup. Never test a restore against the active prefix.

Don't treat a live `sync` of selected objects as a consistent SlateDB backup.
Don't restore the bucket alone while retaining newer Postgres append receipts.

## Verify changes

```sh
bun run test:s2-lite
bun run test:cli:e2e
```

The storage test requires Docker Compose 2.24.4 or newer. It creates an isolated
project with random ports and removes only its own containers and volumes. It
checks durable acknowledgments, conditional concurrent appends, timestamp and
retention settings, crash recovery, path-style and virtual-hosted S3 addressing,
streaming reads, and deletion.

CLI tests require the native `s2` binary, PostgreSQL, and Redis as described in
[`packages/cli/README.md`](../packages/cli/README.md#live-server-tests). They use a
temporary persistent Lite database and exercise chat history and live follower
reconnection across crashes.

Upstream references: [S2 Lite](https://s2.dev/docs/s2-lite),
[pinned server source](https://github.com/s2-streamstore/s2/blob/s2-cli-v0.42.7/lite/src/server.rs),
[Railway buckets](https://docs.railway.com/storage-buckets).
