#!/usr/bin/env python3
"""Create a version-only release commit and tag without changing main."""

import json
import os
from pathlib import Path
import re
import subprocess
import sys


# Compare source commits, not the generated version-only release commits.
RELEASE_PATHS = [
    "packages/cli/src", "packages/cli/skill", "packages/cli/package.json",
    "packages/cli/tsconfig.json", "packages/cli/scripts/build-executables.ts",
    "packages/cli/scripts/build-privacy.ts", "packages/cli/native/privacy",
    "packages/cli/scripts/build-notifications.ts", "packages/cli/native/notifications",
    "packages/web/public/logo192.png", "packages/web/public/logo512.png",
    ".github/actions/build-privacy",
    "packages/cli/LICENSE", "packages/privacy/src", "packages/privacy/package.json", ".bun-version",
    ":(exclude)packages/cli/**/*.test.ts",
    ":(exclude)packages/privacy/**/*.test.ts",
]


def git(*args):
    return subprocess.check_output(["git", *args], text=True).strip()


def stable_version(value):
    if not re.fullmatch(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)", value):
        raise ValueError(f"Expected a stable version, got {value!r}")
    return tuple(map(int, value.split(".")))


def output_tag(tag):
    print(f"Release tag: {tag}")
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            output.write(f"tag={tag}\npublish=true\n")


def release_source(tag):
    message = git("log", "-1", "--format=%B", tag)
    marker = re.search(r"^Yello-Source-Commit: ([0-9a-f]{40})$", message, re.MULTILINE)
    if marker:
        source = marker[1]
        if git("rev-parse", f"{tag}^{{commit}}^") != source:
            raise ValueError(f"Release {tag} has an unexpected parent")
        return source
    return git("rev-parse", f"{tag}^{{commit}}")


def main(source_sha):
    if not re.fullmatch(r"[0-9a-f]{40}", source_sha):
        raise ValueError("Expected a full source commit SHA")
    if git("rev-parse", "HEAD") != source_sha or git("status", "--porcelain"):
        raise ValueError("Release preparation requires a clean checkout of the tested commit")
    git("fetch", "origin", "--tags")
    tags = [tag for tag in git("tag", "--list", "cli-v*").splitlines()
            if re.fullmatch(r"cli-v\d+\.\d+\.\d+", tag)]
    marker = f"Yello-Source-Commit: {source_sha}"
    for tag in tags:
        if marker in git("log", "-1", "--format=%B", tag).splitlines():
            if git("rev-parse", f"{tag}^{{commit}}^") != source_sha:
                raise ValueError(f"Release {tag} has an unexpected parent")
            output_tag(tag)
            return

    if tags:
        previous = max(tags, key=lambda tag: stable_version(tag[5:]))
        changes = git("diff", "--name-only", release_source(previous), source_sha,
                      "--", *RELEASE_PATHS)
        if not changes:
            print(f"No CLI or skill release inputs changed since {previous}; skipping release.")
            if os.environ.get("GITHUB_OUTPUT"):
                with open(os.environ["GITHUB_OUTPUT"], "a") as output:
                    output.write(f"tag={previous}\npublish=false\n")
            return

    package_path = Path("packages/cli/package.json")
    plugin_paths = [Path(f"packages/cli/skill/{host}/plugin.json")
                    for host in [".claude-plugin", ".codex-plugin"]]
    package = json.loads(package_path.read_text())
    plugins = [(path, json.loads(path.read_text())) for path in plugin_paths]
    current = package["version"]
    if any(plugin["version"] != current for _, plugin in plugins):
        raise ValueError("CLI and plugin versions must match")
    highest = max([stable_version(current), *[stable_version(tag[5:]) for tag in tags]])
    version = f"{highest[0]}.{highest[1]}.{highest[2] + 1}"
    tag = f"cli-v{version}"

    lock_path = Path("bun.lock")
    lock, replacements = re.subn(
        r'("packages/cli"\s*:\s*\{\s*"name"\s*:\s*"@yellobook/cli",\s*"version"\s*:\s*")'
        + re.escape(current) + r'(")',
        lambda match: match[1] + version + match[2], lock_path.read_text(),
    )
    if replacements != 1:
        raise ValueError("Expected one matching CLI workspace version in bun.lock")
    for path, metadata in [(package_path, package), *plugins]:
        # Preserve formatting and change only the top-level version field.
        text, replacements = re.subn(
            r'("version"\s*:\s*")' + re.escape(metadata["version"]) + r'(")',
            lambda match: match[1] + version + match[2], path.read_text(), count=1,
        )
        if replacements != 1:
            raise ValueError(f"Missing version in {path}")
        path.write_text(text)
    lock_path.write_text(lock)
    git("add", "--", str(package_path), *map(str, plugin_paths), str(lock_path))
    git("-c", "user.name=github-actions[bot]", "-c",
        "user.email=41898282+github-actions[bot]@users.noreply.github.com",
        "-c", "core.hooksPath=/dev/null", "commit", "-m", f"Release CLI {version}", "-m", marker)
    git("tag", tag)
    git("push", "origin", f"refs/tags/{tag}")
    output_tag(tag)


if __name__ == "__main__":
    main(sys.argv[1])
