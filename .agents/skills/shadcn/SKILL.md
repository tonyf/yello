---
name: shadcn
description: Add, compose, customize, and troubleshoot shadcn/ui components. Use for component, registry, or preset work.
user-invocable: false
allowed-tools: Bash(npx shadcn@latest *), Bash(pnpm dlx shadcn@latest *), Bash(bunx --bun shadcn@latest *)
paths: packages/web/**
---

# shadcn/ui

Use installed components and project conventions to implement the requested UI. Preserve local customizations and the user's chosen design, framework, and scope.

## Project context

In Yello, start with `packages/web/components.json` and the relevant source in `packages/web/src/components/ui/`. Read configuration for aliases, primitive library, icons, and theme paths instead of assuming defaults. Local source determines the APIs of installed components.

Run CLI commands from the target package with its package runner. For Yello, use `bunx --bun shadcn@latest <command>` from `packages/web`. Use `info --json` when resolved configuration is needed; no project context is automatically supplied by this file.

## Essential guidance

- Reuse installed components and variants when they fit. Choose controls by interaction semantics, not option count; independent preferences, exclusive choices, and navigation need different behavior.
- Preserve accessible names, label associations, keyboard interaction, focus behavior, and valid nesting for the installed primitives. Check Radix versus Base APIs before mixing examples.
- Prefer semantic theme tokens and the project's class utilities. Styling examples are defaults, not a reason to reject a requested design or refactor unrelated UI.
- Read component documentation when an API is unfamiliar, local source leaves behavior unresolved, or an upstream change is relevant. The CLI's `docs <component>` command returns URLs to fetch; reuse information already obtained.

## Choose the relevant route

Read only references needed for the task.

| Task | Guidance |
|---|---|
| Compose or repair installed UI | Inspect local components and affected callers. Use [composition](rules/composition.md), [forms](rules/forms.md), or [icons](rules/icons.md) for the relevant pattern. |
| Resolve primitive API differences | [Base versus Radix](rules/base-vs-radix.md) |
| Customize styling or theme | [Styling](rules/styling.md) and, for theme changes, [customization](customization.md) |
| Add a component or registry block | Check whether it is already installed. Use the requested registry, or project configuration and context to choose an appropriate source. Search when discovery is needed. See [CLI](cli.md) for commands. |
| Update installed components or change presets | [Updates and presets](updates.md) |
| Configure a requested MCP integration | [MCP](mcp.md) |

After adding registry code, inspect the affected files for compatible imports, dependencies, primitive APIs, and icon usage. Fix integration issues within the requested scope. Ask about a registry only when the available context cannot resolve a consequential choice.

## Completion

Finish the requested behavior, preserve local customizations, and run checks appropriate to the change. For interaction or layout changes, inspect the affected UI when a runnable environment is available. Fix issues caused by the change; report any validation that remains unavailable. A small copy or spacing edit does not require registry discovery, component updates, or a general styling audit.
