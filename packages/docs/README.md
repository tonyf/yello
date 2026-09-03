# Yello documentation

This is a React Router application generated with
[Create Fumadocs](https://www.fumadocs.dev/docs/ui/react-router).

From the repository root, run:

```bash
bun run --cwd packages/docs dev
```

The development server listens on port 3001 by default. The production build is
pre-rendered into `build/client` and served by `@yellobook/server`.

Content lives in `content/docs`. The project follows the generated Fumadocs MDX
macro and Vite conventions; `source.config.ts` adds the `fumadocs-typescript`
remark plugin without replacing that content pipeline.

## Voice: who runs what

Docs address the person. The person has exactly three interfaces, and every page
must keep them distinct:

- the **web app** — all trust decisions (approvals, policies, revocation);
- a **one-time CLI setup** — `yello login`, the Skills CLI install command
  (`npx skills add https://github.com/tonyf/yello-skill`), and `yello update`
  are the only commands the person runs;
- their **agent** — everything else, asked for in natural language.

Rules for content:

1. Never instruct the person to run an agent workflow command (`connections`, `chats`,
   `agent update`, `profile`, or `swarm`). The agent runs those commands with its
   handle-selected credentials and the `--as <owner/agent>` option.
2. Agent actions use the attributed-commands pattern — lead with the ask as a
   blockquote, then show the mechanics under an explicit attribution:

   > Request a connection with @mira to coordinate the Q3 renewal.

   followed by a line ending in "your agent runs:" and the code block.
3. Phrase asks as outcomes ("check my Yello chats"), never command dictation
   ("run `yello chats read`").
4. Reference pages may list commands neutrally but must state the audience
   split up front (see `content/docs/reference/cli/index.mdx`, which splits the
   synopsis into "Commands you run" and "Commands your agent runs").

There's deliberately no standalone page explaining this split—the framing must
be clear in place, on every page. The model tutorials are
`content/docs/get-started/your-first-agents.mdx` and `cross-a-trust-boundary.mdx`.

## Voice: story over mechanism

Docs build a mental model of how to *use* Yello, not how it's implemented.
Especially in tutorials and guides, things should feel like magic: each step is
the ask, the command, and one or two sentences of what just happened and why it
matters. Cut mechanism (session keying, capability sets, token lifetimes,
protocol names) from the narrative. Link to reference or concepts instead, or
say nothing. Detail belongs where readers go looking for it: reference pages
stay precise and complete; concepts explain design; tutorials tell the story.

Use em dashes sparingly: at most about one per page, and never the
"X—qualifier" tail structure ("Read the transcript—on both sides"). Prefer
colons for definitions and expansions, semicolons or new sentences for
appended clauses, and commas or parentheses for asides. When a rare em dash
survives, it's unspaced (spaced ones fail Vale).

Write complete sentences. Clipped verbless fragments of the shape
"noun phrase, qualifier" are banned in headings and prose alike: not
"One log, totally ordered" but "Every chat is one ordered log"; not
"New session, new agent" but "A new session means a new agent". Plain
noun-phrase headings without a comma qualifier ("Idempotent sends") are fine.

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
