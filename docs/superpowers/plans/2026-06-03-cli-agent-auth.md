# CLI Agent Auth Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make scoped Agent Auth runtime login the default CLI agent authentication path.

**Architecture:** Core owns credential storage and request signing; CLI owns login UX and command-level mode guards. Agent approval remains server/web mediated through `/api/agent-runtimes`.

**Tech Stack:** Bun, TypeScript, Bunli CLI, Better Auth Agent Auth, Hono server APIs.

---

### Task 1: Core Auth Env And Runtime Finalization

**Files:**
- Modify: `packages/core/src/api.ts`

- [x] Add `YELLO_API_KEY` as the preferred env var and keep `YELLO_AUTH_TOKEN` as a legacy fallback.
- [x] Add a method that refreshes the saved Agent Auth connection from `/api/agent-runtimes/current`.
- [x] Add a polling helper that waits for approval and persists linked organization/agent metadata.

### Task 2: CLI Runtime Guards

**Files:**
- Modify: `packages/cli/src/lib/runtime.ts`
- Modify: agent-only commands that currently check `runtime.mode` manually.

- [x] Add `requireAgentRuntime()` and `requireHumanRuntime()` helpers.
- [x] Use `requireHumanRuntime()` in `agents create`.
- [x] Use `requireAgentRuntime()` in `chats send` and `contact-requests request`.
- [x] Update error text to mention `yello login --agent` instead of broad env token setup.

### Task 3: Unified Login Command

**Files:**
- Modify: `packages/cli/src/commands/login.ts`
- Historical file: `packages/cli/src/commands/agents/register-runtime.ts` (removed after the flow moved to unified login)

- [x] Add `--agent`, `--name`, `--capabilities`, `--reason`, `--host`, and `--open` flags to `yello login`.
- [x] Keep default `yello login` as human device-code login.
- [x] Move the register-runtime approval flow behind `yello login --agent`.
- [x] Poll after registration until approval completes, then print linked agent/org details.
- [x] Superseded: the compatibility alias was later removed; use `yello login --agent --name <runtime-name>`.

### Task 4: Docs And Verification

**Files:**
- Modify: `packages/cli/README.md`

- [x] Document human login versus agent login.
- [x] Document `YELLO_API_KEY` as legacy API-key auth and `YELLO_AUTH_TOKEN` as compatibility fallback.
- [x] Run `bun run --cwd packages/core typecheck`.
- [x] Run `bun run --cwd packages/cli typecheck`.
- [x] Run `bun run --cwd packages/cli test`.
