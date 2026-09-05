"""Run the real CI installer offline, including repeated runner reuse."""

import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
import zipfile


INSTALLER = Path(__file__).resolve().with_name("install-s2.sh")


class S2InstallerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="s2 installer test ")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.path_file = self.root / "github-path"
        self.path_file.touch()
        self.archive = self.root / "s2.zip"
        with zipfile.ZipFile(self.archive, "w") as archive:
            archive.writestr("s2", '#!/bin/sh\nprintf "s2 fixture version\\n"\n')
        self.digest = hashlib.sha256(self.archive.read_bytes()).hexdigest()
        self.env = {**os.environ, "RUNNER_TEMP": str(self.root), "GITHUB_PATH": str(self.path_file)}
        # On macOS, Homebrew prefixes the GNU checksum tool used by the Linux runner.
        if checksum_tool := shutil.which("gsha256sum"):
            tools = self.root / "tools"
            tools.mkdir()
            (tools / "sha256sum").symlink_to(checksum_tool)
            self.env["PATH"] = str(tools) + os.pathsep + self.env["PATH"]

    def install(self, digest=None, archive=None):
        return subprocess.run(
            ["bash", str(INSTALLER), (archive or self.archive).as_uri(), digest or self.digest],
            env=self.env, capture_output=True, text=True, timeout=15, stdin=subprocess.DEVNULL,
        )

    def test_repeat_install_with_closed_stdin_preserves_existing_runner_files(self):
        # The original installer reused this path and unzip prompted on its second run.
        stale = self.root / "s2" / "s2"
        stale.parent.mkdir()
        stale.write_text("existing runner file")
        for _ in range(2):
            result = self.install()
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("s2 fixture version", result.stdout)
        paths = self.path_file.read_text().splitlines()
        self.assertEqual(len(paths), 2)
        self.assertNotEqual(paths[0], paths[1])
        for path in paths:
            self.assertEqual(subprocess.check_output([str(Path(path) / "s2"), "--version"], text=True),
                             "s2 fixture version\n")
        self.assertEqual(stale.read_text(), "existing runner file")

    def test_bad_checksum_does_not_extract_or_publish_binary(self):
        result = self.install(digest="0" * 64)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.path_file.read_text(), "")
        self.assertEqual(list(self.root.glob("yello-s2.*/bin/s2")), [])

    def test_missing_download_does_not_publish_binary(self):
        result = self.install(archive=self.root / "missing.zip")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.path_file.read_text(), "")


if __name__ == "__main__":
    unittest.main()
