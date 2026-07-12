# E2E launch smoke

The Playwright smoke covers invite-gated signup, username onboarding, personal-agent ownership,
explicit organization creation and organization-owned agents, contact request/accept, and chat
create/send/read. Collection calls use the bounded paginated contracts and no legacy
`organizationId` list/request parameter.

Chat uses `YELLO_E2E_LOCAL_S2=1`, a process-local S2-compatible append/tail/read adapter in the
server. It exercises the production durable-send path without production S2 credentials; the
adapter and readback endpoint are disabled unless that explicit e2e flag is set.

Run a migrated local Postgres/Redis stack and built web app, start the server with
`YELLO_E2E_LOCAL_S2=1`, then run:

```sh
DATABASE_URL=postgres://yello@127.0.0.1:55432/yello bun run test:e2e
```

Pull requests run `bun run test:e2e -- --grep @smoke`; nightly and manual runs execute the full
suite. `.github/workflows/e2e.yml` contains the authoritative deterministic stack configuration.
