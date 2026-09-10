# Anti-slop source

- Repository: https://github.com/dmmulroy/anti-slop
- Revision: c44ef22ca116d0ba62a3ff663a0bd13a3f3fa40b
- Source: `src/`; root `LICENSE` and `README.md` are included.
- Local additions: this provenance file and `package.json` declaring the module format.
- Nested third-party provenance: `vendor/eslint-stylistic/UPSTREAM.md` and its accompanying `LICENSE`.

The root Oxlint configuration enables the generic plugin. The copied Effect plugin is inactive because this repository has no direct Effect dependency.
Preserve local changes when comparing or merging a later upstream revision. Upgrade `oxlint` and `@oxlint/plugins` together at exact matching versions.

Local adaptation: `rules/require-readable-spacing-cli.test.ts` invokes the pinned CLI with `bunx --no-install` instead of `pnpm exec`. Rule implementations are unchanged. Run `bun run test:lint-rules` from the repository root to run the copied rule tests.
