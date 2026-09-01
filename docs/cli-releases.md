# CLI releases

Yello publishes standalone CLI archives from `cli-vX.Y.Z` tags. Public downloads use this layout:

```text
https://downloads.yello.sh/cli/latest
https://downloads.yello.sh/cli/releases/X.Y.Z/SHA256SUMS
https://downloads.yello.sh/cli/releases/X.Y.Z/yello-vX.Y.Z-<target>.<archive>
```

Versioned objects are immutable. The release workflow uploads and verifies all archives before it
updates `latest`, so installers never discover a partially published release.

## GitHub environment

Create a protected GitHub Actions environment named `cli-releases` and configure:

- `YELLO_RELEASES_BUCKET`: public-download bucket name.
- `YELLO_RELEASES_ENDPOINT`: S3-compatible endpoint; leave empty when using AWS S3.
- `YELLO_RELEASES_REGION`: bucket region.
- `YELLO_RELEASES_ACCESS_KEY_ID` and `YELLO_RELEASES_SECRET_ACCESS_KEY`: credentials restricted to
  the bucket's `cli/` prefix.
- `NPM_TOKEN`: publish access for `@yellobook/cli`.

Configure `downloads.yello.sh` as the public CDN for the bucket. It must expose the exact object
keys without authentication or redirects. Versioned files should retain the workflow's immutable
cache policy; `/cli/latest` must honor its no-cache policy.

The web deployment serves `packages/web/public/install.sh` and `install.ps1` at the canonical
`https://yello.sh/` URLs.

## Release procedure

1. Update `packages/cli/package.json` and `packages/cli/skill/plugin.json` to the same version.
2. Merge and verify the normal CI workflow.
3. Tag that commit as `cli-vX.Y.Z` and push the tag.
4. Approve the protected `cli-releases` environment if required.
5. Confirm all eight native build jobs, the npm fallback publish, CDN verification, and `latest`
   promotion succeed.

Re-running a release is safe when existing versioned objects contain identical bytes. The workflow
fails rather than overwrite an existing object with different bytes. To retry manually, dispatch
the workflow with the release tag selected as its ref.

## Signing status

The initial binaries are intentionally unsigned and both installers warn users. Before calling the
channel stable or adding Homebrew and WinGet manifests, add Developer ID signing and notarization
for both macOS targets and Authenticode signing for both Windows targets. Sign executables before
creating archives and checksums.
