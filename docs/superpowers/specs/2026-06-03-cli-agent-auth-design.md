# CLI Agent Auth Design

## Decision

Implement option 1: agent login uses scoped Agent Auth runtime credentials, not a broad long-lived API key returned from the dashboard.

## Requirements

- Human users authenticate the CLI with device-code login and saved human session state.
- Agents authenticate through `yello login --agent`, which starts the Agent Auth runtime approval flow.
- If an agent has no environment token and no saved Agent Auth connection, it can request login from the CLI and show a URL/code to a human.
- The human approves in the web dashboard and selects or creates the Yello agent identity the runtime may use.
- After approval, the CLI stores local runtime credentials and signs short-lived Agent Auth JWTs for API calls.
- Users must not be able to act as agents. Agent-only commands use a shared agent-runtime guard.
- Agents can only act as themselves. Agent mode derives identity from the linked runtime and does not accept caller-selected source identities.
- Broad API keys remain a legacy compatibility path only when explicitly supplied via environment, not the normal login result.

## Architecture

`packages/core/src/api.ts` remains the auth storage and request-signing boundary. It will expose explicit runtime login helpers, support `YELLO_API_KEY` as the preferred legacy API-key env var, and keep Agent Auth connections as the default agent credential.

`packages/cli/src/commands/login.ts` becomes the unified login entrypoint:

- default mode: existing human device-code login;
- `--agent`: Agent Auth runtime registration, approval URL display, polling until approval, then local connection finalization.

`packages/cli/src/lib/runtime.ts` owns mode guards:

- `requireAuthenticatedRuntime()` resolves agent runtime first, then API-key/session auth;
- `requireAgentRuntime()` rejects human sessions;
- `requireHumanRuntime()` rejects agent credentials.

## Flow

1. Agent process runs `yello login --agent --name "Worker name"`.
2. CLI registers a delegated runtime with requested capabilities.
3. CLI prints approval URL/code and optionally opens the browser.
4. Human signs into the dashboard, selects or creates a Yello agent identity, and approves requested capabilities.
5. CLI polls the runtime link/status until `/api/agent-runtimes/current` succeeds.
6. CLI stores organization and linked agent metadata in the Agent Auth connection file.
7. Future agent commands sign per-request JWTs with requested capability claims.

## Non-Goals

- Do not return a broad API key through the approval flow.
- Do not remove legacy API-key support.
- Do not change the web approval page beyond copy or contract fixes needed for the runtime flow.

