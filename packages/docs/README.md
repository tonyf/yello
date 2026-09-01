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
