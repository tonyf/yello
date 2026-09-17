# Embedded PostgreSQL

Portless runs `main.ts` for local development. The CLI E2E harness starts the same
entry point with an isolated `PGLITE_DATA_DIR`, database name, and loopback port.
It does not need Docker. Run `bun run --cwd packages/postgres test` for socket
regressions; `bun run test:cli:e2e` covers the complete CLI/server workflow.

## Socket queue patch

PGlite has one PostgreSQL backend. The upstream 0.2.7 socket queue serializes
individual protocol messages, which lets concurrent clients replace each other's
unnamed Parse statements before Bind. It can also strand the queue after an
internal failure or a disconnect during an in-flight transaction. See upstream
[issue 1046](https://github.com/electric-sql/pglite/issues/1046) and
[issue 985](https://github.com/electric-sql/pglite/issues/985).

The pinned Bun patch replaces only the queue, in both package entry points, with
a readable implementation. It retains a connection's ownership until an idle
ReadyForQuery response, including transactions across multiple exchanges. A
standalone Flush does not acquire ownership. Disconnect cleanup runs within the
queue after in-flight execution, sends Sync, and rolls back an abandoned
transaction. Internal errors reject their operation; a backend that cannot
resynchronize rejects subsequent work. Live idle transactions are never rolled
back merely because their connection has no queued message.

The tests exercise real sockets and independent Bun SQL pools, deliberately
interleave Parse/Bind, close an incomplete exchange and transaction, and inject
an internal execution failure. Keep application SQL clients at `prepare: false`,
as in `packages/server/src/db/index.ts`: this patch does not turn PGlite into
independent PostgreSQL sessions or isolate persistent session state such as
named prepared statements and session settings. Hosted PostgreSQL integration tests remain a
separate check of production SQL behavior. Remove the patch only after a released upstream adapter
passes these regressions and the complete E2E suite.
