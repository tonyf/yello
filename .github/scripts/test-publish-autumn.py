"""Check production publishing arguments without contacting Autumn."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


SCRIPT = Path(__file__).with_name("publish-autumn.sh")


class AutumnPublishingTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.script = self.root / ".github/scripts/publish-autumn.sh"
        self.script.parent.mkdir(parents=True)
        shutil.copyfile(SCRIPT, self.script)
        config = self.root / "packages/server/src/autumn.config.ts"
        config.parent.mkdir(parents=True)
        config.write_text('export default { plans: [{ id: "free" }, { id: "new_plan" }] };\n')
        self.calls = self.root / "calls.json"
        bin_dir = self.root / "bin"
        bin_dir.mkdir()
        fake_bun = bin_dir / "bun"
        fake_bun.write_text(
            "#!/usr/bin/env python3\n"
            "import json, os, subprocess, sys\n"
            "from pathlib import Path\n"
            "if sys.argv[1] == '-e':\n"
            "    sys.exit(subprocess.call([os.environ['REAL_BUN'], *sys.argv[1:]]))\n"
            "Path(os.environ['CALLS']).write_text(json.dumps({'args': sys.argv[1:], 'cwd': os.getcwd()}))\n"
            "sys.exit(int(os.environ.get('CLI_EXIT', '0')))\n"
        )
        fake_bun.chmod(0o755)
        self.env = {
            **os.environ,
            "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
            "REAL_BUN": shutil.which("bun") or "bun",
            "CALLS": str(self.calls),
        }
        self.env.pop("AUTUMN_PROD_SECRET_KEY", None)

    def publish(self):
        return subprocess.run(
            ["bash", str(self.script)], cwd=self.root, env=self.env,
            text=True, capture_output=True,
        )

    def test_missing_or_sandbox_key_fails_before_calling_cli(self):
        for key in ["", "am_sk_test_fixture"]:
            with self.subTest(key=key):
                self.env["AUTUMN_PROD_SECRET_KEY"] = key
                result = self.publish()
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("Configure AUTUMN_PROD_SECRET_KEY", result.stderr)
                self.assertFalse(self.calls.exists())

    def test_live_publish_uses_pinned_cli_and_versions_every_plan_without_migrations(self):
        self.env["AUTUMN_PROD_SECRET_KEY"] = "am_sk_live_fixture"
        result = self.publish()
        self.assertEqual(result.returncode, 0, result.stderr)
        call = json.loads(self.calls.read_text())
        args = call["args"]
        self.assertEqual(args[:5], ["./node_modules/atmn/dist/cli.js", "push", "--prod", "--headless", "--yes"])
        self.assertEqual(Path(call["cwd"]).resolve(), (self.root / "packages/server").resolve())
        self.assertEqual(args[args.index("--config") + 1], "src/autumn.config.ts")
        self.assertEqual(json.loads(args[args.index("--plan-intents") + 1]),
                         {"free": "create_version", "new_plan": "create_version"})
        self.assertEqual(json.loads(args[args.index("--migration-drafts") + 1]),
                         {"free": False, "new_plan": False})
        self.assertNotIn(self.env["AUTUMN_PROD_SECRET_KEY"], result.stdout + result.stderr)

    def test_cli_failure_fails_the_job(self):
        self.env.update(AUTUMN_PROD_SECRET_KEY="am_sk_live_fixture", CLI_EXIT="7")
        self.assertEqual(self.publish().returncode, 7)


if __name__ == "__main__":
    unittest.main()
