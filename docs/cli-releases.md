# CLI releases

Yello publishes standalone CLI archives from `cli-vX.Y.Z` tags. Public downloads use this layout:

```text
https://downloads.yello.sh/cli/latest
https://downloads.yello.sh/cli/releases/X.Y.Z/SHA256SUMS
https://downloads.yello.sh/cli/releases/X.Y.Z/yello-vX.Y.Z-<target>.<archive>
```

Versioned objects are immutable. The release workflow uploads and verifies all archives before it
updates `latest`, so installers never discover a partially published release.

## Cloudflare R2 and GitHub environment

Release archives use the dedicated `yello-cli-releases` R2 bucket. Connect `downloads.yello.sh`
as its custom domain. Use region `auto` and the account's `https://<account-id>.r2.cloudflarestorage.com`
S3 endpoint. Restrict the publishing access key to object read/write access on this bucket.


Create a protected GitHub Actions environment named `cli-releases` and configure:

- `YELLO_RELEASES_BUCKET`: public-download bucket name.
- `YELLO_RELEASES_ENDPOINT`: S3-compatible endpoint; leave empty when using AWS S3.
- `YELLO_RELEASES_REGION`: bucket region.
- `YELLO_RELEASES_ACCESS_KEY_ID` and `YELLO_RELEASES_SECRET_ACCESS_KEY`: credentials restricted to
  the bucket's `cli/` prefix.

Configure `downloads.yello.sh` as the public CDN for the bucket. It must expose the exact object
keys without authentication or redirects. Versioned files should retain the workflow's immutable
cache policy; `/cli/latest` must honor its no-cache policy.

The server serves `packages/web/public/install.sh` and `install.ps1` directly at the canonical
`https://yello.sh/` URLs as uncached text. Before promoting `latest`, the release workflow compares
both live scripts with the tagged source and runs the live Unix installer for the exact release.
A missing, stale, or HTML response stops promotion.

## Automatic releases from main

After a successful push build on `main`, `publish-main.yml` compares the tested commit with the
source commit of the most recent CLI release tag. It increments the version only when CLI source,
the bundled skill, shared privacy source or package metadata, the CLI package manifest, build
script, TypeScript configuration, license, or pinned Bun runtime changed. CLI tests, web/server changes, general docs, and publishing-workflow
changes alone don't create a release. This comparison includes changes accumulated across pushes
whose CI failed or was cancelled. The first release is always eligible.

When release inputs change, the workflow publishes the CLI archives and then the matching agent
skill. Failed CI runs, pull requests, and commits superseded on
`main` don't publish. Existing CI concurrency can cancel superseded builds.

The release version is one patch above the highest stable `cli-vX.Y.Z` tag or the CLI package
version, whichever is greater. With a `0.3.0` baseline and no higher tag, the next release is `0.3.1`.
Update the CLI package manifest, both host plugin manifests, and the CLI workspace entry in
`bun.lock` together to a higher minor or major baseline when needed; automatic releases continue
with the next patch in that series. Release jobs validate the tag against the checked-in metadata
before building or publishing.

The preparation script creates a commit containing only version changes in `packages/cli/package.json`,
`packages/cli/skill/.claude-plugin/plugin.json`, `packages/cli/skill/.codex-plugin/plugin.json`,
and `bun.lock`. Its parent is the commit that passed CI. It pushes
that commit as `cli-vX.Y.Z` without changing `main`, so source versions on `main` remain a baseline.
The CLI binaries use the version from the release tag. npm publishing is disabled for now.

The publishing workflow calls `release-cli.yml` directly with the tag. Tags pushed by the workflow's
`GITHUB_TOKEN` don't trigger another push workflow. Re-running preparation for the same source
commit reuses its existing tag. Release runs are serialized to keep version allocation and `latest`
promotion in order. GitHub keeps one pending run in a concurrency group; newer pending runs can
replace older ones.

Configure the `cli-releases` environment and secrets listed above before enabling delivery. Any
required environment approval still applies. GitHub-hosted Linux runners must be available for CI,
and the target platforms' runners must be available for release builds.

## Runner placement

All jobs in `ci.yml` use GitHub-hosted Ubuntu Linux runners. The workflow runs change detection,
lint and formatting, typechecking, a validation build, and conditional CLI end-to-end tests.
The E2E harness supplies embedded PostgreSQL and S2 Lite; the job provides Redis as a service.
Unit tests and separate database integration suites remain available locally and do not run in CI.
See [CI policy](ci.md) for the commands, coverage boundaries, and native privacy E2E job.

All jobs in `publish-main.yml` and `release-cli.yml` use GitHub-hosted runners. Release preparation,
skill publishing, and CDN publishing use Ubuntu. The eight-target release matrix builds archives
on matching Linux, macOS, and Windows runners for x64 and ARM64. Executable and installer E2E
smoke tests run only on Linux; musl tests run in Alpine containers on matching Linux hosts.
The SDK release exercises its packed tarball in a clean consumer project without running unit tests.

Alpine Linux requires the C++ runtime package: `apk add libstdc++`. The installer reports this
requirement if the downloaded musl binary cannot start. Installer smoke tests serve their local
download fixture with Bun and wait for it to respond before starting the installer.

## Manual releases and retries

1. Update the CLI and plugin manifests and the CLI workspace entry in `bun.lock` to the same version.
2. Verify CI, tag the commit as `cli-vX.Y.Z`, and push the tag.
3. Approve the `cli-releases` environment if required.
4. Confirm all eight build jobs, CDN verification, and `latest` promotion succeed.

Re-running a release is safe when existing versioned objects contain identical bytes. The workflow
fails rather than overwrite an existing object with different bytes. To retry publishing, dispatch
`Release CLI` with the existing release tag selected as its ref. Avoid publishing older releases
while automatic delivery is running: a manual release can update the same `latest` pointer.

## Agent skill publishing

The source of truth is `packages/cli/skill/skills/yello-agent/SKILL.md`. The CLI embeds this file
and prints it through `yello skill show`. After CI passes on `main`, `Publish main` copies it to
`SKILL.md` at the root of `tonyf/yello-skill`, where the Skills CLI discovers it.

The sync supports an empty repository, preserves unrelated mirror files, and commits only when
`SKILL.md` changes. Each sync commit records the source commit SHA. Edit the source file in this
repository; direct edits to the mirror's `SKILL.md` are replaced on the next successful sync.

Give the mirror a write-enabled deploy key and save its private key as the `YELLO_SKILL_DEPLOY_KEY`
Actions secret in `tonyf/yello`. The key grants access only to the skill repository. Pull request
runs never receive this publishing step. SSH host keys come from GitHub's HTTPS metadata API.

Skill publishing waits for CLI archive publication, public installer verification, and `latest`
promotion. If the release fails, the skill mirror remains on its previous version.

Install the published skill with:

```sh
npx skills add https://github.com/tonyf/yello-skill
```

Run the publishing script tests locally with `python3 .github/scripts/test-publishing.py`.

## Signing status

macOS release binaries are ad-hoc signed after compilation, before archives and checksums are
created. This requires macOS and its `codesign` tool, but no Developer ID or signing certificate.
The builder verifies the signature, and release CI verifies it again on the extracted archive.
Native privacy helpers require a matching OS, architecture, and libc. Local
`build:executables` builds the current target; the CI matrix produces the complete release set.

Ad-hoc signing provides executable integrity, not a verified publisher identity or notarization.
The installers still warn that releases are unsigned by a trusted publisher. Before calling the
channel stable or adding Homebrew and WinGet manifests, add Developer ID signing and notarization
for both macOS targets and Authenticode signing for both Windows targets.

## Local privacy runtime

Each CLI archive includes a `privacy/` directory containing `yello-privacy` (or
`yello-privacy.exe`) and dependency license notices. Both installers preserve this directory
through installation and update. The privacy-filter.cpp and GGML code is linked into the helper;
the helper requires no Python, GPU driver, or separately installed GGML runtime.

The same build produces `yello-privacy-vX.Y.Z-<target>.<archive>` for npm installations.
These archives contain the helper and `licenses/` at the root. Both archive sets are listed in
the release's SHA256SUMS, uploaded, and verified before `latest` moves. `privacy setup` downloads
the helper for its exact CLI version when a bundled one is unavailable.

The helper's CPU build disables host-native ISA selection, GPU backends, and OpenMP. macOS
builds target macOS 13+. Linux glibc builds use Ubuntu 22.04 (glibc 2.35); musl builds use Alpine
3.22. Windows builds use the static MSVC runtime, with the ClangCL compiler on ARM64.
A separate pull-request workflow builds all eight targets and exercises their packaged CLI
with the pinned F16 model, without publishing.

Model weights are downloaded separately from an immutable Hugging Face revision, verified by
SHA-256, and cached outside the CLI release directory. F16 is the default. Q8 is an explicit
precision/size option; neither version guarantees complete PII detection. See
[local privacy commands](local-privacy-filter.md) for usage and verification.
