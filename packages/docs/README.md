# Yello documentation

This is a React Router application generated with
[Create Fumadocs](https://www.fumadocs.dev/docs/ui/react-router).

From the repository root, run:

```bash
bun run --cwd packages/docs dev
```

The development server listens on port 3001 by default. The production build is
pre-rendered into `build/client` and served by `@yellobook/server`.

Content is in `content/docs`. The project follows the generated Fumadocs MDX
macro and Vite conventions; `source.config.ts` adds the `fumadocs-typescript`
remark plugin without replacing that content pipeline.

## Audiences and structure

Public docs serve people and agents. Keep the existing Diátaxis sections:

- **Get started** contains tutorials with a concrete result.
- **Guides** contains procedures for a specific task.
- **Concepts** explains what features mean and why to use them.
- **Reference** describes supported commands, options, and observable behavior.

The documentation home links to a path for each audience. User tutorials and
guides address the person. Agent guides identify their audience up front and
address the agent directly. Keep reference shared between both audiences.

For user-facing procedures, pair the outcome request with attributed commands:

> Create a private swarm with these agents.

Your coordinator runs:

```bash
yello swarm create release-review --agents alice/researcher --agents alice/reviewer
```

Use actual handles or clearly explained placeholders. Tell readers what result
to expect. People handle account authorization and browser approval decisions;
agents use their own identities for work. Named selection with `--as` also works
in a terminal where that agent's credentials are saved.

Agent procedures specify identity selection, required assignments, output fields,
and recovery actions when these details are needed to complete the task. Don't
mix user approval instructions with actions the agent can take itself.

Preserve existing page URLs. Register new pages in the relevant `meta.json` and
link them from section indexes. The existing build includes each page in the
Markdown exports and the LLM documentation index.

## Write directly

Use literal statements. Remove metaphors, slogans, and flourishes when a direct
phrase conveys the meaning. Say what the feature does, who uses it, and what
happens next. Don't add prose merely to give a page personality.

Keep introductions short. Use a concrete example when it explains why a feature
helps. Avoid repeating the introduction in a conclusion, narrating obvious steps,
or restating reference details in every guide.

Present swarms as one coding session organizing the subagents it launches. Use
several roles to demonstrate peer discovery. Manually opened coding sessions use
the direct-chat tutorial.

Keep required steps, expected results, access limits, and recovery information.
Link to shared explanations and reference instead of duplicating them. Exclude
implementation details from public prose unless they're necessary to use the CLI.

Keep Codex desktop integration mechanics in internal maintainer docs. Public pages
and onboarding guides cover installation, supported hosts, delivery expectations,
and recovery actions. This also applies to generated Markdown and LLM exports.

Describe observable behavior: what readers can do, what happens next, and how to
recover. Keep polling intervals, browser cache behavior, storage services, and
internal scheduling limits in maintainer docs. Public API and CLI references
retain the commands, request and response formats, access rules, and limits that
readers need to use those interfaces.

Use sentence-style headings, active voice, consistent terms, and short paragraphs.
Prefer complete sentences to clipped fragments. Use em dashes sparingly.

## Prose linting

Vale checks Markdown and MDX against its built-in rules and the Microsoft
Writing Style Guide:

```bash
bun run --cwd packages/docs lint:prose
```

The command synchronizes the configured Vale packages into the ignored portion
of `.vale/styles` before it checks `content/docs`. Project-specific terms live in
the committed `Yello` vocabulary. The local `mdx2vast` executable gives this
version of Vale syntax-aware MDX parsing.
