# Render cutover

Production moves from Railway to Render. `render.yaml` declares the web service, Render
Postgres 17 and a Render Key Value (Redis-compatible) instance in Oregon, next to Railway's
`us-west2`. Railway keeps serving `yello.sh` until DNS moves, so every step before the DNS
change is reversible. `railway.toml` and the `RAILWAY_GIT_COMMIT_SHA` fallbacks stay until
Railway is decommissioned, so a Railway deploy in the meantime still runs migrations.

## Before moving data

Every published privacy policy names Railway for hosting, databases and related infrastructure,
and none names Render. Published text can't change in place (`docs/legal-readiness.md`), so before
the data moves:

1. Review Render as a vendor: its DPA, data location and subprocessors. Add a Render row to
   `docs/legal/vendor-inventory.md`.
2. Publish a new legal version whose privacy policy names Render and keeps Railway for the
   rollback window, then set `YELLO_LEGAL_VERSION` to it.

## Create the Blueprint

1. Run `psql "$RAILWAY_DATABASE_PUBLIC_URL" -c 'show server_version'`. If Railway is newer than
   17, change `postgresMajorVersion` in `render.yaml` first, because Render can't change it
   after the database exists.
2. In Render, open [New Blueprint](https://dashboard.render.com/select-repo?type=blueprint),
   pick `tonyf/yello` on `main`, and apply `render.yaml`.
3. Render prompts for every `sync: false` variable. Copy each value from the Railway service's
   Variables tab. When Railway has no value, delete the variable from the Render service
   afterwards. An empty string is not the same as unset: `CHAT_SHARE_HASH_SECRET=""` would
   replace its fallback key.
4. Add any Railway variable that `render.yaml` does not list in the service's Environment tab.
   Skip `DATABASE_URL`, `REDIS_URL`, `PORT` and `RAILWAY_*`.

Copy these values exactly. New values break existing data:

| Variable | What a new value breaks |
| --- | --- |
| `BETTER_AUTH_SECRET` | Every session and every connect link |
| `SECRETS_ENCRYPTION_KEY` | Decrypting stored provider secrets |
| `CHAT_MESSAGE_SIGNING_PRIVATE_JWK` | Verifying signatures on existing chat messages |
| `CHAT_SHARE_HASH_SECRET` | Matching stored PII hashes (unset falls back to the signing JWK) |
| `S2_BASIN`, `S2_ACCESS_TOKEN`, `S2_BASIN_ENDPOINT` | All chat and event history (S2 itself doesn't move) |
| `YELLO_MCP_WEBHOOK_ENCRYPTION_KEY` | Decrypting stored hosted MCP webhook secrets |
| `YELLO_MCP_RESOURCE_URL` | Hosted MCP turns off silently when it's missing |

The first deploy runs migrations against the empty Render database and should pass
`/api/ready` on its `onrender.com` URL. Nothing else uses that database until the restore below.

## Move the data

Postgres is the only state that moves. Every Redis key has a TTL (rate limits, presence
leases, five-minute username reservations, and a 24-hour directional-activity index that is
rebuilt from S2), so Key Value starts empty. S2, Turbopuffer, R2,
Autumn and Resend are external and stay as they are.

1. In the Render database's Access Control, temporarily allow your current IP. Don't sync
   the Blueprint until step 7, because a sync resets the allow list to `render.yaml`.
2. Pause writes: suspend the Render web service, then put Railway in maintenance by scaling its
   service to zero replicas. From here until DNS moves, `yello.sh` is down.
3. Dump Railway into a private temporary directory, using its public database URL from the
   Postgres service's Connect tab. The dump holds live session and OAuth tokens and user data
   unencrypted:

   ```bash
   dump_dir="$(mktemp -d)" && chmod 700 "$dump_dir"
   ```

   ```bash
   pg_dump --format=custom --no-owner --no-acl --dbname "$RAILWAY_DATABASE_PUBLIC_URL" --file "$dump_dir/yello.dump"
   ```

4. Empty the Render database. The first deploy may have applied migrations newer than
   Railway's, and `pg_restore --clean` would leave those tables behind:

   ```bash
   psql "$RENDER_DATABASE_EXTERNAL_URL" -c 'drop schema if exists drizzle cascade; drop schema public cascade; create schema public;'
   ```

5. Restore into Render, using the database's External Database URL:

   ```bash
   pg_restore --no-owner --no-acl --exit-on-error --dbname "$RENDER_DATABASE_EXTERNAL_URL" "$dump_dir/yello.dump"
   ```

6. Compare row counts for `"user"`, `agent_profile`, `session` and `drizzle.__drizzle_migrations` on
   both sides, then delete the dump with `rm -rf "$dump_dir"`. Rollback uses Railway's own
   database, so the dump isn't needed after this.
7. Remove your IP from the database's Access Control.
8. Resume the Render web service, then start a Manual Deploy of the latest commit. A resume
   only restarts the last deploy. The new deploy's log must show `db:migrate` applying the
   migrations newer than Railway's before DNS moves.

Use client tools at least as new as both servers, for example `brew install postgresql@17`.

## Verify on onrender.com

Before DNS moves, the web service answers at its `onrender.com` URL. Auth cookies and
OAuth callbacks are bound to `https://yello.sh`, so sign-in there is expected to fail. Check:

- `curl -fsS https://<service>.onrender.com/api/ready` returns `ready: true`.
- The deploy log shows `db:migrate` finishing and no `[env] Missing` errors.
- Sentry reports the new release under the deployed commit, and the web bundle's
  `VITE_APP_VERSION` is that commit. If it's empty, Render didn't pass `RENDER_GIT_COMMIT` as a
  build arg. Set `VITE_APP_VERSION` explicitly so web releases match the maps CI uploads.

## Move DNS

`yello.sh` is on Cloudflare. A day ahead, lower the TTL on the `yello.sh` and `www` records,
and check that any CAA record allows Render's certificate authorities (Let's Encrypt and
Google Trust Services). The site stays down from the write freeze through DNS propagation and
certificate issuance.

1. In the Render service's Settings, under Custom Domains, confirm `yello.sh` is listed. The
   Blueprint added it.
2. In Cloudflare, delete any `AAAA` records for `yello.sh` and `www`, because Render doesn't
   serve IPv6. Point the records at the target Render shows, set to DNS-only (grey cloud).
3. Wait for Render to verify the domain and issue the certificate.
4. To proxy through Cloudflare again, set SSL/TLS mode to **Full** first, then turn the proxy
   back on.

OAuth redirect URLs, Resend's sending domain and Autumn's webhooks name `yello.sh`, so none
of them change.

## Check production

- Sign in with a password, a magic link, GitHub and Google.
- An existing CLI session still works (`yello whoami`). This proves `BETTER_AUTH_SECRET` and
  the session data moved.
- Open an existing chat. Its history (S2) and signatures (`CHAT_MESSAGE_SIGNING_PRIVATE_JWK`)
  must verify.
- `curl -sI https://yello.sh/api/ready` includes `x-yello-commit` with the deployed commit.
  `release-cli.yml` waits for it before publishing a CLI, so no CLI release publishes until
  this cutover is done.

## Roll back

Until Railway is deleted, revert the Cloudflare record to Railway's target and scale Railway
back up. Writes made on Render after the cutover don't flow back. Roll back only before real
traffic lands, or dump Render into Railway the same way as above.

## Decommission Railway

After a week without rollback, delete the Railway project. Then delete `railway.toml` and the
`RAILWAY_GIT_COMMIT_SHA` fallbacks in `Dockerfile` and `packages/server/src/app.ts`, remove the
Railway row from `docs/legal/vendor-inventory.md`, and drop Railway from the privacy policy in
the next legal version.
