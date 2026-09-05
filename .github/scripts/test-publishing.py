"""Exercise publishing against local bare repositories; no credentials or network."""

import json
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
        skill = self.root / "SKILL.md"
        skill.write_text("---\nname: yello-agent\n---\nFirst\n")
        publish = lambda: run("bash", str(SCRIPTS / "publish-skill.sh"), str(skill),
                              str(self.remote), "a" * 40)
        publish()
        first = run("git", "--git-dir", str(self.remote), "rev-parse", "main")
        publish()
        self.assertEqual(first, run("git", "--git-dir", str(self.remote), "rev-parse", "main"))
        run("git", "pull", "origin", "main", cwd=self.work)
        (self.work / "README.md").write_text("Keep this file\n")
        self.commit()
        skill.write_text("Updated skill\n")
        publish()
        self.assertEqual("Updated skill", run("git", "--git-dir", str(self.remote), "show", "main:SKILL.md"))
        self.assertEqual("Keep this file", run("git", "--git-dir", str(self.remote), "show", "main:README.md"))

    def test_release_versions_retry_and_main_preservation(self):
        for name in ["packages/cli/package.json", "packages/cli/skill/plugin.json"]:
            path = self.work / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text('{"name": "@yellobook/cli", "version": "0.2.0"}\n')
        (self.work / "bun.lock").write_text(
            '{"workspaces": {"packages/cli": {"name": "@yellobook/cli", "version": "0.2.0",}}}\n')
        source = self.commit()
        def prepare(sha):
            run("git", "checkout", "--detach", sha, cwd=self.work)
            return run("python3", str(SCRIPTS / "prepare-cli-release.py"), sha, cwd=self.work)
        prepare(source)
        first = run("git", "rev-parse", "cli-v0.2.1", cwd=self.work)
        self.assertEqual(source, run("git", "--git-dir", str(self.remote), "rev-parse", "main"))
        self.assertEqual(source, run("git", "rev-parse", "cli-v0.2.1^", cwd=self.work))
        for name in ["packages/cli/package.json", "packages/cli/skill/plugin.json"]:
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
        self.assertIn("skipping release", prepare(unrelated_source))
        self.assertEqual("cli-v0.2.1", run("git", "tag", cwd=self.work))
        self.assertEqual(unrelated_source, run("git", "rev-parse", "HEAD", cwd=self.work))

        run("git", "checkout", "main", cwd=self.work)
        (self.work / "packages/cli/src/index.ts").write_text("// CLI behavior changed\n")
        next_source = self.commit()
        prepare(next_source)
        self.assertEqual(next_source, run("git", "rev-parse", "cli-v0.2.2^", cwd=self.work))

        run("git", "checkout", "main", cwd=self.work)
        (self.work / "packages/cli/skill/SKILL.md").write_text("Updated agent instructions\n")
        skill_source = self.commit()
        prepare(skill_source)
        self.assertEqual(skill_source, run("git", "rev-parse", "cli-v0.2.3^", cwd=self.work))

    def test_release_rejects_mismatched_source(self):
        (self.work / "README.md").write_text("Source\n")
        self.commit()
        with self.assertRaises(subprocess.CalledProcessError):
            run("python3", str(SCRIPTS / "prepare-cli-release.py"), "a" * 40, cwd=self.work)
        self.assertEqual("", run("git", "tag", cwd=self.work))


if __name__ == "__main__":
    unittest.main()
