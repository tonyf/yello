#!/usr/bin/env bash
set -euo pipefail

source_file="${1:?Pass the source SKILL.md path}"
remote="${2:?Pass the mirror Git URL}"
source_sha="${3:?Pass the source commit SHA}"
test -s "$source_file"
[[ "$source_sha" =~ ^[0-9a-f]{40}$ ]]

mirror_dir="$(mktemp -d)"
trap 'rm -rf "$mirror_dir"' EXIT
git clone "$remote" "$mirror_dir"
if git -C "$mirror_dir" show-ref --verify --quiet refs/remotes/origin/main; then
  git -C "$mirror_dir" checkout -B main origin/main
else
  git -C "$mirror_dir" checkout --orphan main
fi
cp "$source_file" "$mirror_dir/SKILL.md"
git -C "$mirror_dir" add -- SKILL.md
if git -C "$mirror_dir" diff --cached --quiet; then
  echo "Agent skill is already up to date."
  exit 0
fi
git -C "$mirror_dir" -c user.name='github-actions[bot]' \
  -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
  -c core.hooksPath=/dev/null commit -m "Sync agent skill from yello@$source_sha"
git -C "$mirror_dir" push origin HEAD:refs/heads/main
