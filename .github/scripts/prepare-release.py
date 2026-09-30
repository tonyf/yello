#!/usr/bin/env python3
"""Create a version-only release commit and tag for one product without changing main.

Usage: prepare-release.py cli|sdk <source-sha>
"""

import json
import os
from pathlib import Path
import re
import subprocess
import sys


# Compare source commits, not the generated version-only release commits.
PRODUCTS = {
    "cli": {
        "name": "CLI",
        "workspace": "packages/cli",
        "package": "@yellobook/cli",
        "manifests": ["packages/cli/plugin/plugin.json",
                      "packages/cli/skill/.claude-plugin/plugin.json",
                      "packages/cli/skill/.codex-plugin/plugin.json"],
        "paths": [
            "packages/cli/src", "packages/cli/skill", "packages/cli/plugin", "packages/cli/package.json",
            "packages/cli/scripts/build-plugin-package.ts", "packages/cli/scripts/prepare-plugin-runtime.ts",
            "packages/cli/tsconfig.json", "packages/cli/scripts/build-executables.ts",
            "packages/cli/scripts/build-privacy.ts", "packages/cli/native/privacy",
            "packages/cli/scripts/build-notifications.ts", "packages/cli/native/notifications",
            "packages/web/public/logo192.png", "packages/web/public/logo512.png",
            ".github/actions/build-privacy",
            "packages/cli/LICENSE", "packages/privacy/src", "packages/privacy/package.json", ".bun-version",
            ":(exclude)packages/cli/**/*.test.ts",
            ":(exclude)packages/privacy/**/*.test.ts",
        ],
    },
    # The SDK bundles server protocol code and inlines route types from the whole server
    # source, so any non-test server change can change what it publishes. Dependency ranges
    # count too; lockfile-only bumps don't, matching the CLI.
    "sdk": {
        "name": "SDK",
        "workspace": "packages/sdk",
        "package": "@yellobook/sdk",
        "manifests": [],
        "paths": [
            "packages/sdk/src", "packages/sdk/package.json", "packages/sdk/tsconfig.json",
            "packages/sdk/tsdown.config.ts", "packages/sdk/README.md", "packages/sdk/LICENSE",
            "packages/sdk/THIRD-PARTY-NOTICES", "packages/server/src", "packages/server/package.json",
            "packages/privacy/src", "packages/privacy/package.json", ".bun-version",
            ":(exclude)packages/server/**/*.test.ts",
            ":(exclude)packages/privacy/**/*.test.ts",
        ],
    },
}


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


def main(product_key, source_sha):
    product = PRODUCTS[product_key]
    name, prefix = product["name"], f"{product_key}-v"
    if not re.fullmatch(r"[0-9a-f]{40}", source_sha):
        raise ValueError("Expected a full source commit SHA")
    if git("rev-parse", "HEAD") != source_sha or git("status", "--porcelain"):
        raise ValueError("Release preparation requires a clean checkout of the tested commit")
    git("fetch", "origin", "--tags")
    tags = [tag for tag in git("tag", "--list", f"{prefix}*").splitlines()
            if re.fullmatch(re.escape(prefix) + r"\d+\.\d+\.\d+", tag)]
    marker = f"Yello-Source-Commit: {source_sha}"
    for tag in tags:
        if marker in git("log", "-1", "--format=%B", tag).splitlines():
            if git("rev-parse", f"{tag}^{{commit}}^") != source_sha:
                raise ValueError(f"Release {tag} has an unexpected parent")
            output_tag(tag)
            return

    if tags:
        previous = max(tags, key=lambda tag: stable_version(tag[len(prefix):]))
        changes = git("diff", "--name-only", release_source(previous), source_sha,
                      "--", *product["paths"])
        if not changes:
            print(f"No {name} release inputs changed since {previous}; skipping release.")
            if os.environ.get("GITHUB_OUTPUT"):
                with open(os.environ["GITHUB_OUTPUT"], "a") as output:
                    output.write(f"tag={previous}\npublish=false\n")
            return

    package_path = Path(product["workspace"]) / "package.json"
    plugin_paths = [Path(path) for path in product["manifests"]]
    package = json.loads(package_path.read_text())
    plugins = [(path, json.loads(path.read_text())) for path in plugin_paths]
    current = package["version"]
    if any(plugin["version"] != current for _, plugin in plugins):
        raise ValueError(f"{name} and plugin versions must match")
    highest = max([stable_version(current), *[stable_version(tag[len(prefix):]) for tag in tags]])
    version = f"{highest[0]}.{highest[1]}.{highest[2] + 1}"
    tag = f"{prefix}{version}"

    lock_path = Path("bun.lock")
    lock, replacements = re.subn(
        r'("' + re.escape(product["workspace"]) + r'"\s*:\s*\{\s*"name"\s*:\s*"'
        + re.escape(product["package"]) + r'",\s*"version"\s*:\s*")'
        + re.escape(current) + r'(")',
        lambda match: match[1] + version + match[2], lock_path.read_text(),
    )
    if replacements != 1:
        raise ValueError(f"Expected one matching {name} workspace version in bun.lock")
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
        "-c", "core.hooksPath=/dev/null", "commit", "-m", f"Release {name} {version}", "-m", marker)
    git("tag", tag)
    git("push", "origin", f"refs/tags/{tag}")
    output_tag(tag)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
