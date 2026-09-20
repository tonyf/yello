"""Exercise publishing against local bare repositories; no credentials or network."""

import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


SCRIPTS = Path(__file__).resolve().parent


def run(*args, cwd=None):
    return subprocess.check_output(args, cwd=cwd, text=True, stderr=subprocess.STDOUT).strip()


class PublishingTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.remote = self.root / "remote.git"
        self.work = self.root / "work"
        run("git", "init", "--bare", "--initial-branch=main", str(self.remote))
        run("git", "clone", str(self.remote), str(self.work))
        run("git", "config", "user.name", "Test", cwd=self.work)
        run("git", "config", "user.email", "test@example.com", cwd=self.work)

    def commit(self):
        run("git", "add", ".", cwd=self.work)
        run("git", "commit", "-m", "Source", cwd=self.work)
        run("git", "push", "origin", "main", cwd=self.work)
        return run("git", "rev-parse", "HEAD", cwd=self.work)

    def test_skill_initial_publish_repeat_update_and_unrelated_files(self):
        plugin = self.root / "plugin"
        skill = plugin / "skills/yello-agent/SKILL.md"
        skill.parent.mkdir(parents=True)
        for host in [".claude-plugin", ".codex-plugin"]:
            manifest = plugin / host / "plugin.json"
            manifest.parent.mkdir(parents=True)
            manifest.write_text('{"name":"yello","version":"0.2.0"}\n')
        (plugin / "package.json").write_text(json.dumps({"name":"yello-pi", "pi": {"extensions":["./extensions/yello.ts"], "skills":["./skills/yello-agent"]}}))
        extension = plugin / "extensions/yello.ts"
        extension.parent.mkdir()
        extension.write_text("export default function yello() {}\n")
        (plugin / "plugin.yaml").write_text('name: yello\nversion: "0.2.0"\n')
        (plugin / "__init__.py").write_text('from .hermes_bridge import Bridge\n')
        (plugin / "hermes_bridge.py").write_text('class Bridge: pass\n')
        (plugin / "__pycache__").mkdir()
        (plugin / "__pycache__/hermes_bridge.cpython-311.pyc").write_bytes(b'local cache')
        wrapper = plugin / "scripts/yello"
        wrapper.parent.mkdir()
        wrapper.write_text("#!/bin/sh\nexit 0\n")
        wrapper.chmod(0o755)
        skill.write_text("---\nname: yello-agent\n---\nFirst\n")
        reference = skill.parent / "references/identity.md"
        reference.parent.mkdir()
        reference.write_text("Identity reference\n")
        publish = lambda: run("bash", str(SCRIPTS / "publish-skill.sh"), str(plugin),
                              str(self.remote), "a" * 40)
        publish()
        for asset in ["plugin.yaml", "__init__.py", "hermes_bridge.py"]:
            self.assertEqual((plugin / asset).read_text().strip(),
                             run("git", "--git-dir", str(self.remote), "show", f"main:plugin/{asset}"))
        self.assertEqual("", run("git", "--git-dir", str(self.remote), "ls-tree", "main", "plugin/__pycache__"))
        first = run("git", "--git-dir", str(self.remote), "rev-parse", "main")
        pi = json.loads(run("git", "--git-dir", str(self.remote), "show", "main:package.json"))["pi"]
        self.assertEqual(pi, {"extensions":["./plugin/extensions/yello.ts"], "skills":["./plugin/skills/yello-agent"]})
        for resource in pi["extensions"]:
            self.assertIn("export default", run("git", "--git-dir", str(self.remote), "show", f"main:{resource.removeprefix('./')}"))
        for prefix in ["", "plugin/skills/yello-agent/"]:
            self.assertEqual("Identity reference", run("git", "--git-dir", str(self.remote),
                             "show", f"main:{prefix}references/identity.md"))
        for host in [".claude-plugin", ".codex-plugin"]:
            self.assertEqual("yello", json.loads(run("git", "--git-dir", str(self.remote),
                             "show", f"main:plugin/{host}/plugin.json"))["name"])
        for marketplace in [".claude-plugin/marketplace.json", ".agents/plugins/marketplace.json"]:
            self.assertEqual("yello", json.loads(run("git", "--git-dir", str(self.remote),
                             "show", f"main:{marketplace}"))["name"])
        self.assertTrue(run("git", "--git-dir", str(self.remote), "ls-tree", "main", "plugin/scripts/yello").startswith("100755"))
        publish()
        self.assertEqual(first, run("git", "--git-dir", str(self.remote), "rev-parse", "main"))
        run("git", "pull", "origin", "main", cwd=self.work)
        (self.work / "README.md").write_text("Keep this file\n")
        self.commit()
        skill.write_text("Updated skill\n")
        wrapper.unlink()
        reference.unlink()
        reference.parent.rmdir()
        publish()
        self.assertEqual("Updated skill", run("git", "--git-dir", str(self.remote), "show", "main:SKILL.md"))
        self.assertEqual("", run("git", "--git-dir", str(self.remote), "ls-tree", "main", "plugin/scripts/yello"))
        self.assertEqual("Keep this file", run("git", "--git-dir", str(self.remote), "show", "main:README.md"))
        for prefix in ["", "plugin/skills/yello-agent/"]:
            self.assertEqual("", run("git", "--git-dir", str(self.remote), "ls-tree", "main",
                             f"{prefix}references"))

    def test_release_versions_retry_and_main_preservation(self):
        for name in ["packages/cli/package.json", "packages/cli/skill/.claude-plugin/plugin.json",
                     "packages/cli/skill/.codex-plugin/plugin.json"]:
            path = self.work / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text('{"name": "@yellobook/cli", "version": "0.2.0"}\n')
        (self.work / "bun.lock").write_text(
            '{"workspaces": {"packages/cli": {"name": "@yellobook/cli", "version": "0.2.0",}}}\n')
        skill_path = self.work / "packages/cli/skill/skills/yello-agent/SKILL.md"
        skill_path.parent.mkdir(parents=True)
        skill_path.write_text("Release skill\n")
        (self.work / "packages/cli/skill/package.json").write_text(json.dumps({"pi": {"extensions": ["./extensions/yello.ts"], "skills": ["./skills/yello-agent"]}}))
        (self.work / "packages/cli/skill/plugin.yaml").write_text('name: yello\nversion: "0.2.0"\n')
        (self.work / "packages/cli/skill/__init__.py").write_text('from .hermes_bridge import Bridge\n')
        (self.work / "packages/cli/skill/hermes_bridge.py").write_text('class Bridge: pass\n')
        mirror = self.root / "skill.git"
        run("git", "init", "--bare", "--initial-branch=main", str(mirror))
        source = self.commit()
        def publish_release(version, source_sha):
            # The marketplace job must consume the prepared tag, not the source checkout.
            workflow = (SCRIPTS.parent / "workflows/publish-main.yml").read_text()
            skill_job = workflow.split("\n  skill:\n", 1)[1].split("\n  autumn:\n", 1)[0]
            self.assertIn("needs: [current, prepare, release]", skill_job)
            self.assertIn("ref: ${{ needs.prepare.outputs.tag }}", skill_job)
            self.assertIn("!cancelled()", skill_job)
            self.assertIn("needs.prepare.result == 'success'", skill_job)
            self.assertIn("needs.release.result == 'success' || needs.release.result == 'skipped'", skill_job)
            self.assertIn('https://downloads.yello.sh/cli/releases/$version/SHA256SUMS', skill_job)
            run("git", "checkout", "--detach", f"cli-v{version}", cwd=self.work)
            run("bash", str(SCRIPTS / "publish-skill.sh"), str(self.work / "packages/cli/skill"),
                str(mirror), source_sha)
            for host in [".claude-plugin", ".codex-plugin"]:
                metadata = json.loads(run("git", "--git-dir", str(mirror), "show",
                                          f"main:plugin/{host}/plugin.json"))
                self.assertEqual(version, metadata["version"])
            self.assertIn(f'version: "{version}"', run("git", "--git-dir", str(mirror), "show", "main:plugin/plugin.yaml"))
        def prepare(sha):
            run("git", "checkout", "--detach", sha, cwd=self.work)
            return run("python3", str(SCRIPTS / "prepare-cli-release.py"), sha, cwd=self.work)
        prepare(source)
        publish_release("0.2.1", source)
        first = run("git", "rev-parse", "cli-v0.2.1", cwd=self.work)
        self.assertEqual(source, run("git", "--git-dir", str(self.remote), "rev-parse", "main"))
        self.assertEqual(source, run("git", "rev-parse", "cli-v0.2.1^", cwd=self.work))
        for name in ["packages/cli/package.json", "packages/cli/skill/.claude-plugin/plugin.json",
                     "packages/cli/skill/.codex-plugin/plugin.json"]:
            self.assertEqual("0.2.1", json.loads(run("git", "show", f"cli-v0.2.1:{name}", cwd=self.work))["version"])
        self.assertIn('"version": "0.2.1"', run("git", "show", "cli-v0.2.1:bun.lock", cwd=self.work))
        run("git", "checkout", "--detach", source, cwd=self.work)
        prepare(source)
        self.assertEqual(first, run("git", "rev-parse", "cli-v0.2.1", cwd=self.work))
        run("git", "checkout", "main", cwd=self.work)
        (self.work / "change.txt").write_text("Next push\n")
        test_path = self.work / "packages/cli/src/example.test.ts"
        test_path.parent.mkdir(parents=True, exist_ok=True)
        test_path.write_text("// Test-only change\n")
        unrelated_source = self.commit()
        output = self.root / "outputs"
        run("git", "checkout", "--detach", unrelated_source, cwd=self.work)
        result = subprocess.check_output(
            ["python3", str(SCRIPTS / "prepare-cli-release.py"), unrelated_source],
            cwd=self.work, text=True, env={**os.environ, "GITHUB_OUTPUT": str(output)},
        )
        self.assertIn("skipping release", result)
        self.assertEqual("tag=cli-v0.2.1\npublish=false\n", output.read_text())
        self.assertEqual("cli-v0.2.1", run("git", "tag", cwd=self.work))
        self.assertEqual(unrelated_source, run("git", "rev-parse", "HEAD", cwd=self.work))
        # Recover a missing marketplace after a later, unrelated main push.
        run("git", "--git-dir", str(mirror), "update-ref", "-d", "refs/heads/main")
        publish_release("0.2.1", unrelated_source)


        run("git", "checkout", "main", cwd=self.work)
        (self.work / "packages/cli/src/index.ts").write_text("// CLI behavior changed\n")
        next_source = self.commit()
        prepare(next_source)
        publish_release("0.2.2", next_source)
        self.assertEqual(next_source, run("git", "rev-parse", "cli-v0.2.2^", cwd=self.work))

        run("git", "checkout", "main", cwd=self.work)
        skill = self.work / "packages/cli/skill/skills/yello-agent/SKILL.md"
        skill.parent.mkdir(parents=True, exist_ok=True)
        skill.write_text("Updated agent instructions\n")
        skill_source = self.commit()
        prepare(skill_source)
        self.assertEqual(skill_source, run("git", "rev-parse", "cli-v0.2.3^", cwd=self.work))

        # Native-only changes must create a release even if TypeScript is unchanged.
        run("git", "checkout", "main", cwd=self.work)
        native = self.work / "packages/cli/native/privacy/main.cpp"
        native.parent.mkdir(parents=True)
        native.write_text("// Native privacy behavior changed\n")
        native_source = self.commit()
        prepare(native_source)
        self.assertEqual(native_source, run("git", "rev-parse", "cli-v0.2.4^", cwd=self.work))

    def test_release_rejects_any_host_version_mismatch(self):
        paths = ["packages/cli/package.json", "packages/cli/skill/.claude-plugin/plugin.json",
                 "packages/cli/skill/.codex-plugin/plugin.json", "packages/cli/skill/plugin.yaml"]
        for mismatched in paths[1:]:
            with self.subTest(manifest=mismatched):
                for name in paths:
                    path = self.work / name
                    path.parent.mkdir(parents=True, exist_ok=True)
                    version = "0.1.0" if name == mismatched else "0.2.0"
                    path.write_text(f'name: yello\nversion: "{version}"\n' if name.endswith(".yaml")
                                    else json.dumps({"name": "yello", "version": version}) + "\n")
                source = self.commit()
                with self.assertRaises(subprocess.CalledProcessError) as caught:
                    run("python3", str(SCRIPTS / "prepare-cli-release.py"), source, cwd=self.work)
                self.assertIn("CLI and plugin versions must match", caught.exception.output)
                self.assertEqual("", run("git", "tag", cwd=self.work))
                self.assertEqual("", run("git", "status", "--porcelain", cwd=self.work))

    def test_repository_release_metadata_can_be_prepared(self):
        # Exercise the checked-in versions too: synthetic fixtures cannot catch drift.
        repository = SCRIPTS.parent.parent
        paths = ["packages/cli/package.json", "packages/cli/skill/.claude-plugin/plugin.json",
                 "packages/cli/skill/.codex-plugin/plugin.json", "packages/cli/skill/plugin.yaml", "bun.lock"]
        for name in paths:
            path = self.work / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes((repository / name).read_bytes())
        source = self.commit()
        run("python3", str(SCRIPTS / "prepare-cli-release.py"), source, cwd=self.work)
        version = json.loads((self.work / paths[0]).read_text())["version"]
        for name in paths[1:3]:
            self.assertEqual(version, json.loads((self.work / name).read_text())["version"])
        self.assertIn(f'version: "{version}"', (self.work / paths[3]).read_text())
        self.assertEqual(source, run("git", "rev-parse", f"cli-v{version}^", cwd=self.work))
        self.assertEqual(source, run("git", "--git-dir", str(self.remote), "rev-parse", "main"))

    def test_release_rejects_mismatched_source(self):
        (self.work / "README.md").write_text("Source\n")
        self.commit()
        with self.assertRaises(subprocess.CalledProcessError):
            run("python3", str(SCRIPTS / "prepare-cli-release.py"), "a" * 40, cwd=self.work)
        self.assertEqual("", run("git", "tag", cwd=self.work))


if __name__ == "__main__":
    unittest.main()
