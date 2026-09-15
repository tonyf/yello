# CLI development environment

Run source commands from the repository:

```bash
bun run --cwd packages/cli dev agent status --session development
bun run --cwd packages/cli dev login
```

The launcher uses the API origin returned by `portless get api.yello.dev` and the Portless certificate at `${PORTLESS_STATE_DIR:-$HOME/.portless}/ca.pem`. Start the project's local API before using commands that contact it.

State lives in `<checkout>/.data/cli/state.json`. The existing `/.data/` ignore rule excludes it from Git. Repeated commands in the same checkout reuse this store. Other worktrees have their own development state. The installed `yello` command uses `~/.config/yello/state.json` by default.

Explicit `YELLO_SERVER_URL`, `YELLO_CONFIG_DIR`, and `NODE_EXTRA_CA_CERTS` settings override the development defaults. A relative state-directory override is resolved before the source process starts. The launcher invokes the absolute Bun executable and source entrypoint with dotenv autoload disabled.

When testing native hosts, launch the host with the same local server and absolute state directory. Its hooks, supervisors, and connector children inherit that environment. Keep configuration in the launcher; generated operation commands do not include server or state-directory prefixes. Source commands retain the explicit executable fallback because an installed `yello` on PATH may run different code.

Use an isolated `HOME` in process tests as well as an isolated state directory. Native ownership locks intentionally span state-directory overrides within one home, preventing two transports from claiming the same native context.

Run the CLI checks with `bun run --cwd packages/cli typecheck`, `check`, and `test`. The live-server E2E harness builds the standalone binary and owns its test server and state. Run it with `bun run --cwd packages/cli test:e2e`; see [native delivery validation](native-delivery-validation.md) for infrastructure and host-specific checks.
