# Yello Server

The server proxies chat history and live reads through a private S2 Lite service.
Clients use the same Yello API for either storage backend.

For local chat storage, run `bun run dev:s2` from the repository root. The server
defaults to basin `yello-chats` at `http://127.0.0.1:8080` in development.

Production requires `S2_BASIN` and `S2_BASIN_ENDPOINT`. Lite doesn't require an
`S2_ACCESS_TOKEN`. The server's existing `AWS_*` variables are for application
uploads, not Lite's dedicated stream bucket.

See [S2 Lite setup and operations](../../docs/s2-lite.md) for Docker, Portless,
Railway variables, cutover, backups, and verification.
