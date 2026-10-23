# CI policy

Automated tests run on Linux and exercise end-to-end behavior. Existing unit and integration
tests remain in the repository for focused local debugging; CI does not run them.

## Pull requests and main

`ci.yml` runs lint, formatting, typechecking, and the workspace build on Ubuntu. It retains
Sentry source uploads after successful main builds. The duplicate Docker image build is removed;
Render builds the deployment image (`render.yaml`).

Changes to CLI, server, SDK, shared runtime packages, or CI inputs also run
`bun run test:cli:e2e`. This command exercises the standalone CLI against a live server,
embedded PostgreSQL, Redis, S2 Lite, and real authentication and HTTP boundaries. It includes
the main command journey, visibility approval, and session delivery. The main journey also covers
large-account discovery scheduling; its standalone duplicate test remains opt-in.
Host-specific Codex and Claude tests that require installed host applications remain opt-in.

Privacy changes run one Linux x64 glibc job in `privacy-native.yml`. It tests the packaged CLI
with the pinned real model and verifies npm helper downloads and offline reuse. It does not
upload unused build artifacts. Notification helpers are built by the release workflow instead
of a separate pull-request matrix.

Browser UI behavior and independent PostgreSQL connection races are not covered by the CLI
E2E suite. Use the retained web and PostgreSQL integration tests locally when changing those
areas. Removing their CI jobs reduces automated regression detection for those cases.

## Releases and local checks

Releases still build all eight distributed targets. Only Linux targets run executable and
installer smoke tests. macOS and Windows runtime behavior requires manual validation.
Builds no longer invoke the native privacy protocol unit test; it can be run locally with
`ctest --test-dir packages/cli/native/privacy/build/<target> -C Release --output-on-failure`
after building the helper. Pass `--verify` after the target to `build-privacy.ts` or
`build-notifications.ts` to run the retained local helper runtime checks. Archive packaging
compiles, signs, and checks structural integrity without running those helper tests.
SDK releases typecheck and exercise the packed package in a clean consumer project.

`bun run test` and `bun run validate` retain their full local suites. Workflow concurrency
continues to cancel superseded pull-request runs. Release publishing remains serialized.

## Change record

2026-10-05: The user authorized reducing CI cost, Linux-only testing, and E2E-only automated
tests. Local unit tests and existing release platforms are retained. In the October 1 sample
run, the unit job took 16 minutes, the live E2E job took about 4 minutes, and the notification
and privacy workflows started 13 native jobs. The revised PR configuration has one native
privacy E2E job and no broad unit job. Dollar savings depend on quotas and which paths change.

GitHub documents [runner and storage billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions)
and [workflow concurrency](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency).
Linux has lower hosted runner rates than Windows or macOS, and removing unused artifacts
avoids their storage charges.

Implementation and validation status are recorded in the pull request. Changes to CLI package
metadata and the native build script allocate an automatic patch release after successful main
CI; merging requires explicit release authorization under the working agreement.
