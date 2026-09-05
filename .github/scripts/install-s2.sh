#!/usr/bin/env bash
# Optional URL/checksum arguments let regression tests use a local archive.
set -euo pipefail

archive_url=${1:-https://github.com/s2-streamstore/s2/releases/download/s2-cli-v0.42.7/s2-x86_64-unknown-linux-gnu.zip}
archive_sha256=${2:-824e5c5236d12018fec37551cc223b5b48a472928c8d79f63b81e29b9a61a105}
: "${RUNNER_TEMP:?RUNNER_TEMP must be set}"
: "${GITHUB_PATH:?GITHUB_PATH must be set}"

s2_install_dir=$(mktemp -d "${RUNNER_TEMP}/yello-s2.XXXXXX")
curl --fail --location --retry 3 "$archive_url" --output "${s2_install_dir}/s2.zip"
echo "$archive_sha256  ${s2_install_dir}/s2.zip" | sha256sum --check --strict
unzip -q "${s2_install_dir}/s2.zip" -d "${s2_install_dir}/bin"
chmod +x "${s2_install_dir}/bin/s2"
"${s2_install_dir}/bin/s2" --version
echo "${s2_install_dir}/bin" >> "$GITHUB_PATH"
