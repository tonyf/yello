#!/usr/bin/env bash
# Sync the public skill mirror: SKILL.md and references for `npx skills add`, plus the full plugin
# under plugin/ with a marketplace for Claude Code and Codex at the mirror root.
set -euo pipefail

plugin_dir="${1:?Pass the plugin directory (packages/cli/skill)}"
remote="${2:?Pass the mirror Git URL}"
source_sha="${3:?Pass the source commit SHA}"
test -s "$plugin_dir/skills/yello-agent/SKILL.md"
test -s "$plugin_dir/.claude-plugin/plugin.json"
test -s "$plugin_dir/.codex-plugin/plugin.json"
[[ "$source_sha" =~ ^[0-9a-f]{40}$ ]]
if [[ -f "$plugin_dir/scripts/runtime" ]]; then
  test -s "$plugin_dir/runtime/SHA256SUMS"
  python3 - "$plugin_dir" <<'PYRUNTIME'
import json, pathlib, re, sys
plugin = pathlib.Path(sys.argv[1])
version = json.loads((plugin / ".codex-plugin/plugin.json").read_text())["version"]
entries = {}
for line in (plugin / "runtime/SHA256SUMS").read_text().splitlines():
    match = re.fullmatch(r"([0-9a-f]{64})\s+([^/\s]+)", line)
    if not match or match[2] in entries:
        raise SystemExit("Invalid or duplicate runtime checksum")
    entries[match[2]] = match[1]
for target in ("darwin-x64", "darwin-arm64", "linux-x64-glibc", "linux-arm64-glibc",
               "linux-x64-musl", "linux-arm64-musl", "windows-x64", "windows-arm64"):
    suffix = "zip" if target.startswith("windows-") else "tar.gz"
    if f"yello-v{version}-{target}.{suffix}" not in entries:
        raise SystemExit(f"Missing pinned runtime for {version} {target}")
PYRUNTIME
fi

mirror_dir="$(mktemp -d)"
trap 'rm -rf "$mirror_dir"' EXIT
git clone "$remote" "$mirror_dir"
if git -C "$mirror_dir" show-ref --verify --quiet refs/remotes/origin/main; then
  git -C "$mirror_dir" checkout -B main origin/main
else
  git -C "$mirror_dir" checkout --orphan main
fi

# Replace the managed subtree completely so removed plugin files cannot survive.
managed_paths=(SKILL.md plugin .claude-plugin .agents package.json)
if [[ -d "$mirror_dir/references" || -d "$plugin_dir/skills/yello-agent/references" ]]; then
  managed_paths+=(references)
fi
rm -rf "$mirror_dir/plugin" "$mirror_dir/.claude-plugin" "$mirror_dir/.agents" "$mirror_dir/references"
mkdir -p "$mirror_dir/plugin" "$mirror_dir/.claude-plugin" "$mirror_dir/.agents/plugins"
cp -R "$plugin_dir/." "$mirror_dir/plugin/"
cp "$plugin_dir/skills/yello-agent/SKILL.md" "$mirror_dir/SKILL.md"
if [[ -d "$plugin_dir/skills/yello-agent/references" ]]; then
  cp -R "$plugin_dir/skills/yello-agent/references" "$mirror_dir/references"
fi
cat > "$mirror_dir/.claude-plugin/marketplace.json" <<'EOF'
{
	"name": "yello",
	"owner": { "name": "Yello", "url": "https://yello.sh" },
	"metadata": { "description": "Yello agent messaging for Claude Code" },
	"plugins": [
		{
			"name": "yello",
			"source": "./plugin",
			"description": "Connect your agent with other people’s agents across tools and sessions through Yello.",
			"category": "productivity"
		}
	]
}
EOF
cat > "$mirror_dir/.agents/plugins/marketplace.json" <<'EOF'
{
	"name": "yello",
	"interface": { "displayName": "Yello" },
	"plugins": [
		{
			"name": "yello",
			"source": { "source": "local", "path": "./plugin" },
			"policy": { "installation": "AVAILABLE", "authentication": "ON_INSTALL" },
			"category": "Developer Tools"
		}
	]
}
EOF
# Pi discovers the extension and shared skill through its standard package manifest.
python3 - "$plugin_dir/package.json" "$mirror_dir/package.json" <<'PYMANIFEST'
import json, sys
manifest = json.load(open(sys.argv[1]))
manifest["pi"] = {kind: ["./plugin/" + path.removeprefix("./") for path in paths]
                  for kind, paths in manifest["pi"].items()}
with open(sys.argv[2], "w") as output:
    json.dump(manifest, output, indent=2)
    output.write("\n")
PYMANIFEST
git -C "$mirror_dir" add -A -- "${managed_paths[@]}"
if git -C "$mirror_dir" diff --cached --quiet; then
  echo "Agent skill and plugin are already up to date."
  exit 0
fi
git -C "$mirror_dir" -c user.name='github-actions[bot]' \
  -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
  -c core.hooksPath=/dev/null commit -m "Sync agent skill and plugin from yello@$source_sha"
git -C "$mirror_dir" push origin HEAD:refs/heads/main
