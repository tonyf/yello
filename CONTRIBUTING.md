# Contributing

Run `bun install --frozen-lockfile` from the repository root to install the pinned tools.

## Check and format code

| Command | Purpose |
| --- | --- |
| `bun run lint` | Run Oxlint, the web Tailwind class check, and Vale prose linting. |
| `bun run format` | Apply Oxfmt formatting and import sorting. |
| `bun run format:check` | Check formatting without changing files. |
| `bun run check` | Run lint and formatting checks, as CI does. |
| `bun run validate` | Run checks, typechecks, tests, and builds. |

The CLI, server, web, and docs packages also expose `lint`, `lint:fix`, `format`, `format:check`, and `check` scripts.
For example, run `bun run --cwd packages/web check` to check the web package.
Commit hooks check staged code with Oxlint and Oxfmt and run the web class check when web TypeScript files change.

Install the Oxc extension in VS Code or Zed to use the checked-in editor settings.
VS Code recommends the extension automatically. Both editors use Oxlint fixes and Oxfmt formatting on save.

## Tool configuration

The root `.oxlintrc.json` configures Oxlint for all packages. Correctness rules report errors.
Non-null assertions, accessibility diagnostics, and React Compiler diagnostics report warnings by default.
In the CLI, server, and web packages, all configured warning-level rules report errors.
Inline exceptions use `oxlint-disable-next-line` with a rule name and a reason.

The root `.oxfmtrc.json` uses tabs, a tab width of 3, a line width of 120, and double quotes.
The docs package uses two spaces and a line width of 80. Oxfmt sorts imports without adding group separators.
Generated code, dependency directories, vendored skills, database migrations, and the web stylesheet are excluded as configured.
Markdown, MDX, YAML, and TOML remain outside the formatting check; Vale still checks documentation prose.

## Differences from Biome

[Oxlint](https://oxc.rs/docs/guide/usage/linter) and [Oxfmt](https://oxc.rs/docs/guide/usage/formatter) replace Biome.
Their rule sets and formatting output differ, so this configuration isn't an exact rule-for-rule translation.

[oxlint-plugin-complexity](https://github.com/itaymendel/oxlint-plugin-complexity) retains the cognitive-complexity limit of 15.
It reports errors in the CLI, server, and web packages and remains disabled in docs.
The plugin also checks cyclomatic complexity at its default limit of 20. `minLines: 0` includes short functions.
Its counting differs from Biome, including how it handles nested callbacks and React components.
Oxlint loads this plugin through its JavaScript plugin support. Use Node.js 24 or later alongside Bun; the vendored anti-slop plugin loads TypeScript source directly.

Biome's CLI `noUndeclaredDependencies` rule has no native equivalent in the installed Oxlint version and is no longer enforced.
TypeScript still checks module resolution through `bun run typecheck`.
The repository's Tailwind class check and docs prose linting remain separate checks.

## Anti-slop rules

All 18 generic [anti-slop rules](https://github.com/dmmulroy/anti-slop) are enabled, along with `oxc/no-accumulating-spread`.
They report errors in production CLI, server, and web code and warnings by default in other packages.
Package lint commands, commit hooks, and CI enforce the same configuration.

CLI, server, and web `.test` and `.spec` files keep correctness and readable-spacing checks.
They disable complexity, the other anti-slop rules, explicit-any and non-null-assertion restrictions, and accumulating-spread checks.
The CLI’s `e2e/support` and `src/**/fixtures` directories use the same test exceptions.
This permits module mocks, fixture casts, and longer test scenarios without per-fixture exceptions.
The rules cover type assertions and safety comments, broad types, module mocking, runtime type checks, array processing, and readable spacing.
Review findings before changing behavior. For example, omitting an object property differs from assigning `undefined`.

The source lives in `tools/oxlint/anti-slop/`, with its revision and local adaptations recorded in `UPSTREAM.md`.
Rule implementations retain their upstream formatting and are excluded from application lint and formatting checks.
The Effect rules are copied for provenance but aren't enabled because no package depends directly on Effect.
Keep `oxlint` and `@oxlint/plugins` pinned to the same version. Run `bun run test:lint-rules` after changing or updating the rules.
The root test command includes these tests.
