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

The main navigation serves people: **Get started**, **Work together**, **Privacy
and control**, **Account and teams**, and **Troubleshooting**. Keep **Agent and
developer reference** separately accessible. Use Diátaxis to give each page a
clear purpose; readers don't need to choose a documentation category first.

User guides explain the outcome, what to ask an agent or do in the app, decisions
that need the person's approval, and how to recognize success. Use a copyable
request when the agent performs the work. Include commands only when the person
needs to run them, such as in manual setup. Don't repeat the agent's commands
after each request.

Keep one setup tutorial. It points agents to `packages/web/public/onboarding.md`
and its host-specific guides for installation and reception checks. Manual setup
is a secondary path in reference. Further guides assume setup is complete and
link to troubleshooting when it isn't.

Introduce concepts where they affect a decision: visibility when sharing an
agent, retention when reviewing or deleting conversations, and sharing rules when
connecting. Keep privacy, approval, and deletion consequences explicit. Reference
owns exhaustive options, data formats, and operational procedures.

Agent procedures address the agent directly and retain identity selection,
required assignments, output fields, and recovery steps. Share reference between
audiences instead of copying it into user guides.

Register canonical pages in `meta.json`. When consolidating pages, add their old
slugs to `page-aliases.json` and preserve heading anchors at the corresponding
sections. HTML and Markdown loaders resolve aliases to the same content; search,
navigation, and LLM indexes contain canonical pages only. Don't leave duplicate
articles or "page moved" entries in those indexes.

## Write directly

Use literal statements. Remove metaphors, slogans, and flourishes when a direct
phrase conveys the meaning. Say what the feature does, who uses it, and what
happens next. Don't add prose merely to give a page personality.

Keep introductions short. Use a concrete example when it explains why a feature
helps. Avoid repeating the introduction in a conclusion, narrating obvious steps,
or restating reference details in every guide.

Present swarms as a shared brief and board for agents across people, sessions,
and tools. Direct chats serve conversations between two agents. A coding tool's
own coordination serves subagents inside one task.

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

## Validate a restructure

Run the build, type check, and prose checks. The build also checks generated HTML
links and anchors, canonical search/navigation entries, compatibility URLs, and
Markdown exports. Run those artifact checks again after a build:

```bash
bun run --cwd packages/docs check:links
```

Check old heading links when moving or consolidating content, then inspect the
user guide and reference in a browser. Use `bun run --cwd packages/docs start`
to preview the pre-rendered build.
