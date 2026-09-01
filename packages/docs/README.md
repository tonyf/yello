# Yello documentation

This is a React Router application generated with
[Create Fumadocs](https://github.com/fuma-nama/fumadocs).

From the repository root, run:

```bash
bun run --cwd packages/docs dev
```

The development server listens on port 3001 by default. The production build is
pre-rendered into `build/client` and served by `@yellobook/server`.

Content lives in `content/docs`. The project follows the generated Fumadocs MDX
macro and Vite conventions; `source.config.ts` adds the `fumadocs-typescript`
remark plugin without replacing that content pipeline.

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
